import { patchMatchesContent, type EvalCase } from './cases.js';
import { changedLineCount, groundTruthLines, removedLineCount, reversePatch, type FilePatch } from './patch.js';

export interface BugRef {
  source: EvalCase['source'];
  project: string;
  bug: number;
}

export interface FixMeta {
  repoUrl: string;
  fixCommit: string;
  language: EvalCase['language'];
}

export const LIMITS = { maxFiles: 2, maxChangedLines: 20, maxFileLines: 3000 };

export type RejectReason =
  | 'no_source_files'
  | 'adds_or_removes_files'
  | 'too_many_files'
  | 'too_many_lines'
  | 'only_additions'
  | 'file_unavailable'
  | 'file_too_long'
  | 'patch_mismatch';

const EXTENSIONS: Record<EvalCase['language'], RegExp> = {
  python: /\.py$/,
  javascript: /\.(js|mjs|cjs)$/,
};

/** Source code in the case's language; tests, docs and examples are not what a fix fixes. */
export function isSourceFile(path: string, language: EvalCase['language']): boolean {
  if (!EXTENSIONS[language].test(path)) return false;
  const parts = path.split('/');
  const name = parts[parts.length - 1];
  if (parts.some((p) => ['test', 'tests', 'spec', '__tests__', 'docs', 'doc', 'examples', 'benchmarks'].includes(p))) return false;
  if (/^test_.*\.py$/.test(name) || /_test\.py$/.test(name) || /^conftest\.py$/.test(name)) return false;
  if (/\.(test|spec)\.[cm]?js$/.test(name)) return false;
  return true;
}

export function caseId(ref: BugRef): string {
  return `${ref.source}-${ref.project.toLowerCase().replace(/[^a-z0-9.]+/g, '-')}-${ref.bug}`;
}

/**
 * Turn a fix into a case, or say why it can't be one. The fix must be small
 * (at most 2 files, 20 changed lines), only edit existing source files, and
 * change or remove at least one line: a fix that only adds code (a whole new
 * feature, say) leaves nothing in the buggy version to point at.
 */
export async function caseFromFix(
  ref: BugRef,
  meta: FixMeta,
  fixFiles: FilePatch[],
  buggyContentFor: (filename: string) => Promise<string | null>,
): Promise<{ case: EvalCase } | { reject: RejectReason }> {
  const source = fixFiles.filter((f) => isSourceFile(f.filename, meta.language));
  if (!source.length) return { reject: 'no_source_files' };
  if (source.some((f) => f.status !== 'modified')) return { reject: 'adds_or_removes_files' };
  if (source.length > LIMITS.maxFiles) return { reject: 'too_many_files' };
  if (source.reduce((n, f) => n + changedLineCount(f.patch), 0) > LIMITS.maxChangedLines) return { reject: 'too_many_lines' };
  if (source.every((f) => removedLineCount(f.patch) === 0)) return { reject: 'only_additions' };

  const files: EvalCase['files'] = [];
  for (const fix of source) {
    const buggyContent = await buggyContentFor(fix.filename);
    if (buggyContent === null) return { reject: 'file_unavailable' };
    const lineCount = buggyContent.split('\n').length;
    if (lineCount > LIMITS.maxFileLines) return { reject: 'file_too_long' };
    const patch = reversePatch(fix.patch);
    if (!patchMatchesContent(patch, buggyContent)) return { reject: 'patch_mismatch' };
    const groundTruth = groundTruthLines(patch).filter((n) => n <= lineCount);
    files.push({ filename: fix.filename, buggyContent, patch, groundTruth });
  }

  return {
    case: {
      id: caseId(ref),
      source: ref.source,
      project: ref.project,
      bug: ref.bug,
      repoUrl: meta.repoUrl,
      fixCommit: meta.fixCommit,
      language: meta.language,
      files,
    },
  };
}

/** Up to `n` items spread evenly from first to last. */
export function pickEvenly<T>(items: T[], n: number): T[] {
  if (items.length <= n) return [...items];
  if (n === 1) return [items[0]];
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]);
}
