import crypto from 'node:crypto';
import type { ReviewIssue, Severity, Verdict } from '../types.js';

export interface KnownFinding {
  file: string;
  line: number;
  message: string;
  fingerprint: string | null;
}

/**
 * Identifies the code a finding points at, not its line number: the path plus
 * the line's text with whitespace collapsed. Survives lines moving when code
 * is added above.
 */
export function fingerprint(file: string, lineText: string): string {
  const code = lineText.replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha1').update(`${file}\0${code}`).digest('hex');
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'was', 'this', 'that', 'with', 'into', 'from', 'which', 'when', 'than',
  'then', 'there', 'here', 'its', 'can', 'could', 'should', 'would', 'will', 'may', 'might', 'not',
  'but', 'all', 'any', 'has', 'have', 'been', 'being', 'does', 'did', 'you', 'your', 'also', 'only',
]);

function words(message: string): Set<string> {
  const out = new Set<string>();
  for (const raw of message.toLowerCase().match(/[a-z0-9_]+/g) ?? []) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    // Crude stemming: "concatenates" / "concatenated" / "concatenating" meet.
    out.add(raw.replace(/(ing|ed|es|s)$/, ''));
  }
  return out;
}

function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared);
}

/**
 * Was this finding already reported on the PR? The model rewords itself from
 * run to run, so exact text never matches. A repeat is the same file and
 * either the same code (fingerprint) with a loosely similar message, or a
 * very similar message within a few lines.
 */
export function isRepeat(issue: KnownFinding, earlier: KnownFinding[]): boolean {
  return earlier.some((old) => {
    if (old.file !== issue.file) return false;
    const sim = similarity(old.message, issue.message);
    if (old.fingerprint && old.fingerprint === issue.fingerprint && sim >= 0.3) return true;
    return Math.abs(old.line - issue.line) <= 10 && sim >= 0.6;
  });
}

const RANK: Record<Severity, number> = { suggestion: 0, warning: 1, critical: 2 };

export function filterBySeverity<T extends Pick<ReviewIssue, 'severity'>>(issues: T[], threshold: Severity): T[] {
  return issues.filter((issue) => RANK[issue.severity] >= RANK[threshold]);
}

/** Informational only: reviews are always posted as COMMENT. */
export function verdictFor(issues: Array<Pick<ReviewIssue, 'severity'>>): Verdict {
  if (issues.some((i) => i.severity === 'critical')) return 'REQUEST_CHANGES';
  return issues.length ? 'COMMENT' : 'APPROVE';
}
