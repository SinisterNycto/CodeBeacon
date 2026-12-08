/**
 * The repositories the verifier's tools read during an eval: each case's
 * project at the buggy commit, unpacked into eval/repos/<case id>/ by
 * `npm run eval:repos`. Not committed; downloaded code is only ever read.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoSnapshot } from '../review/tools.js';
import type { EvalCase } from './cases.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '__pycache__']);
export const MAX_SNAPSHOT_FILE_BYTES = 300_000;
const BUGSINPY_RAW = 'https://raw.githubusercontent.com/soarsmu/BugsInPy/master';

function walk(root: string, relative: string, out: string[]) {
  // A Dirent for a symlink is neither a file nor a directory, so links are never followed.
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, path, out);
    } else if (entry.isFile() && lstatSync(join(root, path)).size <= MAX_SNAPSHOT_FILE_BYTES) {
      out.push(path);
    }
  }
}

/** The text files under `dir`, read once and kept in memory. */
export function dirSnapshot(dir: string): RepoSnapshot {
  let files: Map<string, string> | null = null;
  const load = () => {
    if (files) return files;
    const paths: string[] = [];
    walk(dir, '', paths);
    files = new Map();
    for (const path of paths.sort()) {
      const content = readFileSync(join(dir, path), 'utf8');
      if (!content.includes('\0')) files.set(path, content);
    }
    return files;
  };
  return {
    listFiles: async () => [...load().keys()],
    readFile: async (path) => load().get(path) ?? null,
  };
}

/** The commit or tag that has the bug. */
export async function buggyRefFor(c: EvalCase, getText: (url: string) => Promise<string>): Promise<string> {
  if (c.source === 'bugsjs') return `Bug-${c.bug}`;
  const info = await getText(`${BUGSINPY_RAW}/projects/${c.project}/bugs/${c.bug}/bug.info`);
  const sha = info.match(/buggy_commit_id\s*=\s*"?([^"\s]+)/)?.[1];
  if (!sha || !/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`${c.id}: no buggy commit id in bug.info`);
  return sha;
}

export function tarballUrl(c: EvalCase, ref: string): string {
  const slug = c.repoUrl.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/)?.[1];
  if (!slug) throw new Error(`${c.id}: not a github repository url: ${c.repoUrl}`);
  return `https://codeload.github.com/${slug}/tar.gz/${ref}`;
}
