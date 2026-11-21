import type { EvalCase } from './cases.js';
import type { Severity } from '../types.js';
import type { TokenUsage } from '../model/provider.js';

export const TOLERANCE = 3;

export interface Finding {
  file: string;
  line: number;
  severity: Severity;
  message: string;
}

/**
 * A finding hits when it is in a file the fix changed, within `tolerance`
 * lines of a line the fix touched. Models often point at the line before or
 * after the real culprit (the `if` instead of its body), hence the slack.
 */
export function isHit(c: Pick<EvalCase, 'files'>, finding: Pick<Finding, 'file' | 'line'>, tolerance = TOLERANCE): boolean {
  const file = c.files.find((f) => f.filename === finding.file);
  return !!file && file.groundTruth.some((n) => Math.abs(n - finding.line) <= tolerance);
}

export function scoreCase(c: Pick<EvalCase, 'files'>, findings: Array<Pick<Finding, 'file' | 'line'>>, tolerance = TOLERANCE) {
  const hits = findings.filter((f) => isHit(c, f, tolerance)).length;
  return { caught: hits > 0, findings: findings.length, hits, falsePositives: findings.length - hits };
}

/** What one case produced in a run. */
export interface CaseResult {
  id: string;
  findings: Array<Finding & { hit: boolean }>;
  /** Files whose model answer could not be read, even after a second try. */
  failedFiles: string[];
  usage: TokenUsage;
  ms: number;
  /** The case could not be run (network, provider error); it is left out of the metrics. */
  error?: string;
}

export interface Metrics {
  caught: number;
  /** Share of cases with at least one finding on the bug; null with no cases. */
  recall: number | null;
  findings: number;
  hits: number;
  /** Share of findings on the bug; null with no findings. A lower bound: a miss can still be a real problem. */
  precision: number | null;
  /** Findings not on the bug, per case. */
  falsePositivesPerCase: number | null;
}

export interface Summary {
  cases: number;
  errors: number;
  failedFiles: number;
  /** Every finding. */
  all: Metrics;
  /** Critical and warning only: what a repo with `severity_threshold: warning` would see. */
  strict: Metrics;
  usage: TokenUsage;
}

function metrics(results: CaseResult[], keep: (f: Finding) => boolean): Metrics {
  const findings = results.flatMap((r) => r.findings.filter(keep));
  const hits = findings.filter((f) => f.hit).length;
  const caught = results.filter((r) => r.findings.some((f) => keep(f) && f.hit)).length;
  const n = results.length;
  return {
    caught,
    recall: n ? caught / n : null,
    findings: findings.length,
    hits,
    precision: findings.length ? hits / findings.length : null,
    falsePositivesPerCase: n ? (findings.length - hits) / n : null,
  };
}

export function summarize(results: CaseResult[]): Summary {
  const scored = results.filter((r) => !r.error);
  return {
    cases: scored.length,
    errors: results.length - scored.length,
    failedFiles: scored.reduce((n, r) => n + r.failedFiles.length, 0),
    all: metrics(scored, () => true),
    strict: metrics(scored, (f) => f.severity !== 'suggestion'),
    usage: scored.reduce(
      (u, r) => ({ inputTokens: u.inputTokens + r.usage.inputTokens, outputTokens: u.outputTokens + r.usage.outputTokens }),
      { inputTokens: 0, outputTokens: 0 },
    ),
  };
}
