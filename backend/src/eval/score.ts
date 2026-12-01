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

/** A finding the verify step dropped, kept so a run can be read afterwards. */
export type RejectedFinding = Finding & { hit: boolean; reason: string; calls: string[] };

/** What the original fix, reviewed as a PR, produced. A hit here is a false alarm on correct code. */
export interface ControlResult {
  findings: Array<Finding & { hit: boolean }>;
  failedFiles: string[];
  rejected?: RejectedFinding[];
  /** The clean fix could not be reviewed; the case is left out of the control metrics. */
  error?: string;
}

/** What one case produced in a run. */
export interface CaseResult {
  id: string;
  findings: Array<Finding & { hit: boolean }>;
  /** Files whose model answer could not be read, even after a second try. */
  failedFiles: string[];
  /** Present when the run verified findings; not counted in any metric. */
  rejected?: RejectedFinding[];
  usage: TokenUsage;
  ms: number;
  /** The case could not be run (network, provider error); it is left out of the metrics. */
  error?: string;
  /** Present when the run included the clean-fix control. */
  control?: ControlResult;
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

export interface ControlMetrics {
  /** Clean fixes with a finding on the lines the fix wrote. */
  flagged: number;
  flaggedRate: number | null;
  /** Every finding on the clean fix, per case. */
  findingsPerCase: number | null;
  /** Bug caught and its clean fix not flagged: the reviewer told the two apart. */
  netCaught: number;
  netRecall: number | null;
}

export interface Summary {
  cases: number;
  errors: number;
  failedFiles: number;
  /** Every finding. */
  all: Metrics;
  /** Critical and warning only: what a repo with `severity_threshold: warning` would see. */
  strict: Metrics;
  /** Null when the run had no control. Counts only cases where both versions were reviewed. */
  control: { cases: number; errors: number; all: ControlMetrics; strict: ControlMetrics } | null;
  usage: TokenUsage;
}

const strict = (f: Finding) => f.severity !== 'suggestion';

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

function controlMetrics(results: CaseResult[], keep: (f: Finding) => boolean): ControlMetrics {
  const n = results.length;
  const flaggedCase = (r: CaseResult) => r.control!.findings.some((f) => keep(f) && f.hit);
  const flagged = results.filter(flaggedCase).length;
  const netCaught = results.filter((r) => r.findings.some((f) => keep(f) && f.hit) && !flaggedCase(r)).length;
  const findings = results.reduce((sum, r) => sum + r.control!.findings.filter(keep).length, 0);
  return {
    flagged,
    flaggedRate: n ? flagged / n : null,
    findingsPerCase: n ? findings / n : null,
    netCaught,
    netRecall: n ? netCaught / n : null,
  };
}

export function summarize(results: CaseResult[]): Summary {
  const scored = results.filter((r) => !r.error);
  const withControl = scored.filter((r) => r.control);
  const paired = withControl.filter((r) => !r.control!.error);
  return {
    cases: scored.length,
    errors: results.length - scored.length,
    failedFiles: scored.reduce((n, r) => n + r.failedFiles.length, 0),
    all: metrics(scored, () => true),
    strict: metrics(scored, strict),
    control: withControl.length
      ? {
          cases: paired.length,
          errors: withControl.length - paired.length,
          all: controlMetrics(paired, () => true),
          strict: controlMetrics(paired, strict),
        }
      : null,
    usage: scored.reduce(
      (u, r) => ({ inputTokens: u.inputTokens + r.usage.inputTokens, outputTokens: u.outputTokens + r.usage.outputTokens }),
      { inputTokens: 0, outputTokens: 0 },
    ),
  };
}
