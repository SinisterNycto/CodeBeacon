import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { applyPatch, groundTruthLines, reversePatch } from './patch.js';

/**
 * One real bug fix, turned around: `patch` is the fix reversed (fixed ->
 * buggy), `buggyContent` the file with the bug, and `groundTruth` the buggy
 * lines the fix touched (new-side line numbers of `patch`).
 */
export interface EvalCase {
  id: string;
  source: 'bugsinpy' | 'bugsjs';
  project: string;
  bug: number;
  repoUrl: string;
  /** Upstream commit (or dataset tag) that fixed the bug; for reference only, never shown to the model. */
  fixCommit: string;
  language: 'python' | 'javascript';
  files: EvalFile[];
}

export interface EvalFile {
  filename: string;
  buggyContent: string;
  patch: string;
  groundTruth: number[];
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Every added and context line of the patch is in the file at its new-side line number. */
export function patchMatchesContent(patch: string, content: string): boolean {
  const lines = content.split('\n');
  let next = 0;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    const hunk = raw.match(HUNK);
    if (hunk) {
      next = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith('\\') || raw.startsWith('-')) continue;
    if (lines[next - 1] !== raw.slice(1)) return false;
    next++;
  }
  return inHunk;
}

export function validateCase(c: EvalCase): string[] {
  const problems: string[] = [];
  if (!c.id || !/^[a-z0-9._-]+$/.test(c.id)) problems.push('id must be lower case letters, digits, dots, dashes');
  if (!Array.isArray(c.files) || c.files.length === 0) problems.push('no files');
  for (const file of c.files ?? []) {
    const lineCount = file.buggyContent.split('\n').length;
    if (!file.groundTruth.length) problems.push(`${file.filename}: no ground truth`);
    if (file.groundTruth.some((n) => !Number.isInteger(n) || n < 1 || n > lineCount)) {
      problems.push(`${file.filename}: ground truth outside the file`);
    }
    if (!patchMatchesContent(file.patch, file.buggyContent)) {
      problems.push(`${file.filename}: patch does not match the buggy content`);
    }
  }
  return problems;
}

/** All cases in `dir` (or the named ones), validated, sorted by id. */
export function loadCases(dir: string, { ids }: { ids?: string[] } = {}): EvalCase[] {
  const cases: EvalCase[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const c = JSON.parse(readFileSync(join(dir, name), 'utf8')) as EvalCase;
    const problems = validateCase(c);
    if (problems.length) throw new Error(`invalid case ${name}: ${problems.join('; ')}`);
    cases.push(c);
  }
  cases.sort((a, b) => a.id.localeCompare(b.id));
  if (!ids) return cases;
  const byId = new Map(cases.map((c) => [c.id, c]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`unknown case ids: ${missing.join(', ')}`);
  return ids.map((id) => byId.get(id)!);
}

/**
 * A neutral PR title. The fix's own commit message would tell the model where
 * the bug is, so it is never used.
 */
export function prTitleFor(c: EvalCase): string {
  return `Update ${c.files.map((f) => basename(f.filename)).join(', ')}`;
}

/**
 * The clean-fix control for a case: the original fix as the pull request, so
 * `buggyContent` holds the fixed file and `groundTruth` the lines the fix
 * wrote. A finding there is a false alarm on correct code. Without the control
 * a reviewer that flags every changed line would score perfectly.
 */
export function controlCase(c: EvalCase): EvalCase {
  return {
    ...c,
    files: c.files.map((f) => {
      const fixPatch = reversePatch(f.patch);
      const fixedContent = applyPatch(f.buggyContent, fixPatch);
      const lineCount = fixedContent.split('\n').length;
      return {
        filename: f.filename,
        buggyContent: fixedContent,
        patch: fixPatch,
        groundTruth: groundTruthLines(fixPatch).filter((n) => n <= lineCount),
      };
    }),
  };
}
