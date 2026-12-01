/**
 * npm run eval:repos [-- --cases <id>,<id>]
 *
 * Downloads each case's project at the buggy commit into eval/repos/<case id>/
 * (about 50 public GitHub tarballs). Cases already there are skipped.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { loadCases } from './cases.js';
import { buggyRefFor, tarballUrl } from './repos.js';

const EVAL_DIR = fileURLToPath(new URL('../../eval/', import.meta.url));
const REPOS_DIR = join(EVAL_DIR, 'repos');
const run = promisify(execFile);

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { headers: { 'user-agent': 'codebeacon-eval' }, signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return response;
}

const { values } = parseArgs({ options: { cases: { type: 'string' } } });
const ids = values.cases?.split(',').map((s) => s.trim()).filter(Boolean);
const cases = loadCases(join(EVAL_DIR, 'cases'), { ids });
mkdirSync(REPOS_DIR, { recursive: true });

for (const [index, c] of cases.entries()) {
  const target = join(REPOS_DIR, c.id);
  if (existsSync(target)) continue;
  const ref = await buggyRefFor(c, async (url) => (await get(url)).text());
  const archive = join(REPOS_DIR, `${c.id}.tar.gz`);
  const partial = `${target}.partial`;
  writeFileSync(archive, Buffer.from(await (await get(tarballUrl(c, ref))).arrayBuffer()));
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial);
  await run('tar', ['-xzf', archive, '-C', partial, '--strip-components=1']);
  renameSync(partial, target);
  rmSync(archive);
  console.log(`[${index + 1}/${cases.length}] ${c.id} @ ${ref}`);
}
console.log(`repositories are in ${REPOS_DIR}`);
