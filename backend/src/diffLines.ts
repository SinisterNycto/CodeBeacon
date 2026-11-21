import type { FileReview, LineMap, PullRequestFile, ReviewIssue, ReviewResult, Severity, Verdict } from './types.js';

export const MAX_DIFF_CHARS = 120_000;

/**
 * New-file line numbers GitHub will accept on a pull request review comment.
 * Includes added lines and unchanged context lines inside each hunk.
 */
export function commentableLines(patch: string | undefined | null): Set<number> {
  const lines = new Set<number>();
  if (!patch) return lines;

  let newLine = 0;
  let inHunk = false;

  for (const raw of patch.split('\n')) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith('\\')) continue;
    if (raw.startsWith('+')) {
      lines.add(newLine);
      newLine += 1;
    } else if (raw.startsWith('-')) {
      continue;
    } else {
      lines.add(newLine);
      newLine += 1;
    }
  }

  return lines;
}

export function buildLineMap(files: PullRequestFile[] | null | undefined): LineMap {
  const map: LineMap = new Map();
  for (const file of files || []) {
    if (!file?.filename) continue;
    map.set(file.filename, commentableLines(file.patch));
  }
  return map;
}

export function formatDiff(files: PullRequestFile[] | null | undefined): string {
  const body = (files || [])
    .map((file) => {
      const patch = file.patch
        ? file.patch
        : '[patch omitted by GitHub because this file is too large]';
      return `File: ${file.filename}\nStatus: ${file.status}\nChanges:\n${patch}\n---\n`;
    })
    .join('\n');

  if (body.length <= MAX_DIFF_CHARS) return body;
  return `${body.slice(0, MAX_DIFF_CHARS)}\n\n[Diff truncated to ${MAX_DIFF_CHARS} characters. Review only the portion above.]\n`;
}

function normalizeVerdict(verdict: unknown): Verdict {
  const value = String(verdict || '').toUpperCase();
  if (value === 'APPROVE' || value === 'REQUEST_CHANGES' || value === 'COMMENT') return value;
  return 'COMMENT';
}

function normalizeSeverity(severity: unknown): Severity {
  const value = String(severity || '').toLowerCase();
  if (value === 'critical' || value === 'warning' || value === 'suggestion') return value;
  return 'suggestion';
}

/** Turn whatever JSON the model produced into a well-formed ReviewResult. */
export function normalizeReview(parsed: unknown): ReviewResult {
  const input = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const issues = Array.isArray(input.issues) ? input.issues : [];
  return {
    summary: typeof input.summary === 'string' && input.summary.trim()
      ? input.summary.trim()
      : 'No summary returned.',
    verdict: normalizeVerdict(input.verdict),
    issues: issues
      .filter((issue): issue is Record<string, unknown> => Boolean(issue) && typeof issue === 'object')
      .map((issue) => ({
        file: typeof issue.file === 'string' ? issue.file.trim() : '',
        line: Number.isFinite(Number(issue.line)) ? Number(issue.line) : 0,
        severity: normalizeSeverity(issue.severity),
        message: typeof issue.message === 'string' ? issue.message.trim() : '',
      }))
      .filter((issue) => issue.file && issue.message),
  };
}

/** One file's answer; every issue is pinned to `filename` whatever the model wrote. */
export function normalizeFileReview(parsed: unknown, filename: string): FileReview {
  const input = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const issues = Array.isArray(input.issues) ? input.issues : [];
  return {
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    issues: issues
      .filter((issue): issue is Record<string, unknown> => Boolean(issue) && typeof issue === 'object')
      .map((issue) => ({
        file: filename,
        line: Number.isFinite(Number(issue.line)) ? Number(issue.line) : 0,
        severity: normalizeSeverity(issue.severity),
        message: typeof issue.message === 'string' ? issue.message.trim() : '',
      }))
      .filter((issue) => issue.message),
  };
}

export function splitIssues<T extends Pick<ReviewIssue, 'file' | 'line'>>(
  issues: T[] | null | undefined,
  lineMap: LineMap | null | undefined,
): { inline: T[]; unmet: T[] } {
  const inline: T[] = [];
  const unmet: T[] = [];
  for (const issue of issues || []) {
    const allowed = lineMap?.get(issue.file);
    if (allowed && allowed.has(issue.line)) inline.push(issue);
    else unmet.push(issue);
  }
  return { inline, unmet };
}
