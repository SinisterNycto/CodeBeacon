import { createReviewer } from '../reviewer.js';
import { reviewFiles } from '../review/engine.js';
import { ReviewParseError, errorMessage } from '../errors.js';
import { controlCase, prTitleFor, type EvalCase } from './cases.js';
import { isHit, summarize, type CaseResult, type ControlResult, type Finding, type RejectedFinding, type Summary } from './score.js';
import { QuotaExhaustedError } from './throttle.js';
import { CacheMissError } from './cache.js';
import { changedLineCount } from './patch.js';
import { createVerifier, type Verifier } from '../review/verify.js';
import { overlaySnapshot, type RepoSnapshot } from '../review/tools.js';
import type { Logger } from '../logger.js';
import type { ModelProvider, TokenUsage } from '../model/provider.js';
import type { PromptId } from '../review/prompts.js';
import type { Reviewer } from '../types.js';

export type VerifyMode = 'tools' | 'no-tools';

export interface VerifyOptions {
  mode: VerifyMode;
  /** The repository at the case's buggy commit; the version under review is laid over it. */
  snapshotFor: (c: EvalCase) => RepoSnapshot;
}

export interface RunResult {
  model: string;
  prompt: PromptId;
  /** Set when findings were checked by the verifier, with or without tools. */
  verify?: VerifyMode;
  /** False when a quota stopped the run before every case was asked. */
  complete: boolean;
  cases: CaseResult[];
  summary: Summary;
}

interface RunOptions {
  cases: EvalCase[];
  provider: ModelProvider;
  model: string;
  prompt: PromptId;
  logger: Logger;
  /** Also review each case's original fix; findings on it are false alarms. Doubles the calls. */
  control?: boolean;
  /** Passed to the engine; the CLI sets the provider's production value. */
  contextMaxChars?: number;
  onCase?: (result: CaseResult, index: number) => void;
  verify?: VerifyOptions;
}

/** Adds up token usage reported by every call made through it. */
function metered(provider: ModelProvider) {
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  return {
    usage,
    provider: {
      async generate(request) {
        const response = await provider.generate(request);
        usage.inputTokens += response.usage?.inputTokens ?? 0;
        usage.outputTokens += response.usage?.outputTokens ?? 0;
        return response;
      },
    } satisfies ModelProvider,
  };
}

/** One version of a case through the production engine; findings marked by whether they hit `c`'s ground truth. */
async function review(
  c: EvalCase,
  reviewer: Pick<Reviewer, 'reviewFile'>,
  contextMaxChars: number | undefined,
  check?: { verifier: Verifier; snapshot: RepoSnapshot },
) {
  const snapshot = check && overlaySnapshot(check.snapshot, Object.fromEntries(c.files.map((f) => [f.filename, f.buggyContent])));
  const dropped: RejectedFinding[] = [];
  const mark = ({ file, line, severity, message }: Finding) => ({ file, line, severity, message, hit: isHit(c, { file, line }) });
  const outcome = await reviewFiles({
    files: c.files.map((f) => ({ filename: f.filename, status: 'modified', patch: f.patch, additions: changedLineCount(f.patch) })),
    contentFor: async (filename) => c.files.find((f) => f.filename === filename)?.buggyContent ?? null,
    prTitle: prTitleFor(c),
    repoConfig: { rules: [], severityThreshold: 'suggestion' },
    earlier: [],
    reviewer,
    concurrency: 1,
    contextMaxChars,
    verify: check && (async (finding, about) => {
      const verdict = await check.verifier.verify({
        filename: finding.file, line: finding.line, severity: finding.severity, message: finding.message,
        ...about, snapshot: snapshot!,
      });
      if (!verdict.keep) dropped.push({ ...mark(finding), reason: verdict.reason, calls: verdict.calls });
      return verdict.keep;
    }),
  });
  return {
    findings: outcome.issues.map(mark),
    failedFiles: outcome.failedFiles,
    ...(check ? { rejected: dropped } : {}),
  };
}

/**
 * Every case through the production engine, one file at a time: no repo
 * rules, every severity kept, no earlier findings, and no fallback model, so
 * the numbers belong to the model named. With `control`, each case's original
 * fix is reviewed right after its buggy version, so a quota stop never leaves
 * half a pair.
 */
export async function runEval({ cases, provider, model, prompt, logger, control = false, contextMaxChars, onCase, verify }: RunOptions): Promise<RunResult> {
  const results: CaseResult[] = [];
  let complete = true;

  for (const [index, c] of cases.entries()) {
    const meter = metered(provider);
    const reviewer = createReviewer(
      { reviewModel: model, reviewFallbackModel: model, reviewPrompt: prompt },
      { provider: meter.provider, logger },
    );
    const check = verify && {
      verifier: createVerifier({ model, tools: verify.mode === 'tools' }, { provider: meter.provider, logger }),
      snapshot: verify.snapshotFor(c),
    };
    const started = Date.now();
    let result: CaseResult;
    try {
      const buggy = await review(c, reviewer, contextMaxChars, check);
      result = { id: c.id, ...buggy, usage: meter.usage, ms: 0 };
    } catch (error) {
      // A replay that lacks an answer means the recording is stale: stop.
      if (error instanceof CacheMissError) throw error;
      if (error instanceof QuotaExhaustedError) {
        logger.warn({ case: c.id }, 'quota used up; stopping the run');
        complete = false;
        break;
      }
      // A model that can't answer in the schema missed the bug.
      result = error instanceof ReviewParseError
        ? { id: c.id, findings: [], failedFiles: c.files.map((f) => f.filename), usage: meter.usage, ms: 0 }
        : { id: c.id, findings: [], failedFiles: [], usage: meter.usage, ms: 0, error: errorMessage(error) };
    }
    if (control && !result.error) {
      const clean = controlCase(c);
      let outcome: ControlResult;
      try {
        outcome = await review(clean, reviewer, contextMaxChars, check);
      } catch (error) {
        if (error instanceof CacheMissError) throw error;
        if (error instanceof QuotaExhaustedError) {
          // The buggy answer is cached, so the rerun asks only for this fix.
          logger.warn({ case: c.id }, 'quota used up during the control; stopping the run');
          complete = false;
          break;
        }
        outcome = error instanceof ReviewParseError
          ? { findings: [], failedFiles: clean.files.map((f) => f.filename) }
          : { findings: [], failedFiles: [], error: errorMessage(error) };
      }
      result.control = outcome;
    }
    result.ms = Date.now() - started;
    results.push(result);
    onCase?.(result, index);
  }

  return { model, prompt, ...(verify ? { verify: verify.mode } : {}), complete, cases: results, summary: summarize(results) };
}
