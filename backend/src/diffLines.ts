import type { FileReview, LineMap, PullRequestFile, ReviewIssue, Severity } from './types.js';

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

function normalizeSeverity(severity: unknown): Severity {
  const value = String(severity || '').toLowerCase();
  if (value === 'critical' || value === 'warning' || value === 'suggestion') return value;
  return 'suggestion';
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
