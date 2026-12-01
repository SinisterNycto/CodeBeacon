/**
 * Builds the benchmark from two published datasets of real bug fixes.
 *
 *   npm run eval:build -- --discover   find every bug that passes the filters,
 *                                      write eval/candidates.json and pick
 *                                      eval/sources.json from it
 *   npm run eval:build                 fetch the bugs in eval/sources.json and
 *                                      write eval/cases/<id>.json
 *
 * BugsInPy (github.com/soarsmu/BugsInPy) lists, per bug, the buggy and fixed
 * commits of a Python project and the fix with test changes removed.
 * BugsJS (github.com/BugsJS) keeps a fork per JavaScript project with tags
 * `Bug-N` (buggy) and `Bug-N-fix` (the source fix only).
 *
 * Network only here: raw.githubusercontent.com and github.com for files and
 * diffs, one GitHub API call for the BugsInPy file list, `git ls-remote` for
 * BugsJS tags. Set GITHUB_TOKEN to raise the API limit if needed.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { splitFilePatches, type FilePatch } from './patch.js';
import { caseFromFix, caseId, pickEvenly, type BugRef, type FixMeta, type RejectReason } from './sources.js';
import type { EvalCase } from './cases.js';

const EVAL_DIR = fileURLToPath(new URL('../../eval/', import.meta.url));
const CASES_DIR = join(EVAL_DIR, 'cases');
const BUGSINPY = 'soarsmu/BugsInPy';
// pencilblue (BugsJS) and ansible (BugsInPy) are GPL-3.0: their files are left
// out rather than copied into this repository.
const EXCLUDED_PROJECTS = new Set(['ansible', 'pencilblue']);
const BUGSJS_PROJECTS = ['bower', 'eslint', 'express', 'hessian.js', 'hexo', 'karma', 'mongoose', 'node_redis', 'shields'];
const PER_PROJECT = { bugsinpy: 2, bugsjs: 2 };

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, { api = false } = {}): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { 'user-agent': 'codebeacon-eval' };
    if (api && process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) return null;
    if (response.ok) return response.text();
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    throw new Error(`GET ${url} -> ${response.status}`);
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

function parseInfo(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([a-z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

interface Fetched {
  meta: FixMeta;
  files: FilePatch[];
  contentFor: (filename: string) => Promise<string | null>;
}

async function fetchBugsInPy(ref: BugRef): Promise<Fetched | null> {
  const base = `https://raw.githubusercontent.com/${BUGSINPY}/master/projects/${ref.project}`;
  const [projectInfo, bugInfo, patch] = await Promise.all([
    get(`${base}/project.info`),
    get(`${base}/bugs/${ref.bug}/bug.info`),
    get(`${base}/bugs/${ref.bug}/bug_patch.txt`),
  ]);
  if (!projectInfo || !bugInfo || !patch) return null;
  const repoUrl = parseInfo(projectInfo).github_url.replace(/\.git$/, '').replace(/\/$/, '');
  const { buggy_commit_id: buggy, fixed_commit_id: fixed } = parseInfo(bugInfo);
  const slug = repoUrl.replace('https://github.com/', '');
  return {
    meta: { repoUrl, fixCommit: fixed, language: 'python' },
    files: splitFilePatches(patch),
    contentFor: (filename) => get(`https://raw.githubusercontent.com/${slug}/${buggy}/${filename}`),
  };
}

async function fetchBugsJS(ref: BugRef): Promise<Fetched | null> {
  const repo = `BugsJS/${ref.project}`;
  const diff = await get(`https://github.com/${repo}/compare/Bug-${ref.bug}...Bug-${ref.bug}-fix.diff`);
  if (!diff) return null;
  return {
    meta: { repoUrl: `https://github.com/${repo}`, fixCommit: `Bug-${ref.bug}-fix`, language: 'javascript' },
    files: splitFilePatches(diff),
    contentFor: (filename) => get(`https://raw.githubusercontent.com/${repo}/Bug-${ref.bug}/${filename}`),
  };
}

async function buildOne(ref: BugRef): Promise<{ case: EvalCase } | { reject: RejectReason | 'not_found' }> {
  const fetched = ref.source === 'bugsinpy' ? await fetchBugsInPy(ref) : await fetchBugsJS(ref);
  if (!fetched) return { reject: 'not_found' };
  return caseFromFix(ref, fetched.meta, fetched.files, fetched.contentFor);
}

async function allBugsInPy(): Promise<BugRef[]> {
  const tree = await get(`https://api.github.com/repos/${BUGSINPY}/git/trees/master?recursive=1`, { api: true });
  const paths: string[] = JSON.parse(tree!).tree.map((t: { path: string }) => t.path);
  return paths
    .map((p) => p.match(/^projects\/([^/]+)\/bugs\/(\d+)\/bug_patch\.txt$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ source: 'bugsinpy' as const, project: m[1], bug: Number(m[2]) }));
}

async function allBugsJS(): Promise<BugRef[]> {
  const refs: BugRef[] = [];
  for (const project of BUGSJS_PROJECTS) {
    const { stdout } = await run('git', ['ls-remote', '--tags', `https://github.com/BugsJS/${project}`]);
    for (const m of stdout.matchAll(/refs\/tags\/Bug-(\d+)-fix$/gm)) refs.push({ source: 'bugsjs', project, bug: Number(m[1]) });
  }
  return refs;
}

function byRef(a: BugRef, b: BugRef) {
  return a.source.localeCompare(b.source) || a.project.localeCompare(b.project) || a.bug - b.bug;
}

async function discover() {
  const refs = [...(await allBugsInPy()), ...(await allBugsJS())].filter((r) => !EXCLUDED_PROJECTS.has(r.project)).sort(byRef);
  console.log(`checking ${refs.length} bugs`);
  const rejected: Record<string, number> = {};
  const accepted: Array<BugRef & { files: number; changedLines: number }> = [];
  let done = 0;
  await mapLimit(refs, 8, async (ref) => {
    try {
      const result = await buildOne(ref);
      if ('case' in result) {
        const changedLines = result.case.files.reduce((n, f) => n + f.patch.split('\n').filter((l) => /^[+-]/.test(l)).length, 0);
        accepted.push({ ...ref, files: result.case.files.length, changedLines });
      } else {
        rejected[result.reject] = (rejected[result.reject] ?? 0) + 1;
      }
    } catch (error) {
      rejected.error = (rejected.error ?? 0) + 1;
      console.warn(`${caseId(ref)}: ${(error as Error).message}`);
    }
    if (++done % 50 === 0) console.log(`${done}/${refs.length}`);
  });
  accepted.sort(byRef);
  writeFileSync(join(EVAL_DIR, 'candidates.json'), JSON.stringify({ accepted, rejected }, null, 2) + '\n');

  const groups = new Map<string, BugRef[]>();
  for (const a of accepted) {
    const key = `${a.source}/${a.project}`;
    groups.set(key, [...(groups.get(key) ?? []), { source: a.source, project: a.project, bug: a.bug }]);
  }
  const sources = [...groups.values()].flatMap((g) => pickEvenly(g, PER_PROJECT[g[0].source]));
  writeFileSync(join(EVAL_DIR, 'sources.json'), JSON.stringify(sources, null, 2) + '\n');
  console.log(`accepted ${accepted.length}, rejected`, rejected, `-> ${sources.length} sources`);
}

async function build() {
  const sources: BugRef[] = JSON.parse(readFileSync(join(EVAL_DIR, 'sources.json'), 'utf8'));
  mkdirSync(CASES_DIR, { recursive: true });
  const wanted = new Set(sources.map(caseId));
  for (const name of readdirSync(CASES_DIR)) {
    if (name.endsWith('.json') && !wanted.has(name.slice(0, -5))) rmSync(join(CASES_DIR, name));
  }
  const results = await mapLimit(sources, 6, async (ref) => ({ ref, result: await buildOne(ref) }));
  let failed = 0;
  for (const { ref, result } of results) {
    if ('case' in result) {
      writeFileSync(join(CASES_DIR, `${result.case.id}.json`), JSON.stringify(result.case, null, 2) + '\n');
    } else {
      failed++;
      console.error(`${caseId(ref)}: ${result.reject}`);
    }
  }
  console.log(`wrote ${results.length - failed} cases to eval/cases`);
  if (failed) process.exitCode = 1;
}

await (process.argv.includes('--discover') ? discover() : build());
