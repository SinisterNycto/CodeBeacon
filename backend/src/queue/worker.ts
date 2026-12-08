import type { Job } from 'pg-boss';
import { errorMessage, isRetryable } from '../errors.js';
import { buildLineMap } from '../diffLines.js';
import { collectCalls, type CallRecord } from '../model/meter.js';
import { syncFeedback } from '../feedback/sync.js';
import { selectFiles } from '../review/files.js';
import { parseRepoConfig } from '../review/repoConfig.js';
import { reviewFiles, type Finding } from '../review/engine.js';
import { verdictFor } from '../review/findings.js';
import { publishReview } from '../review/publish.js';
import { memorySnapshot } from '../review/tools.js';
import type { Verifier } from '../review/verify.js';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type { FeedbackTarget, Github, Mailer, OctokitLike, PullRequestFile, ReviewRun, Reviewer, Store } from '../types.js';
import type { ReviewQueue } from './reviewQueue.js';

/** A review run, or a sync of the feedback on a pull request. */
export type ReviewJobData = { runId: string } | { feedback: FeedbackTarget };

export type WorkerGithub = Pick<Github,
  | 'getOctokit' | 'getPullRequest' | 'listPullRequestFiles' | 'compareCommits' | 'getFileContent' | 'getRepoConfigText'
  | 'startCheckRun' | 'finishCheckRun' | 'upsertSummaryComment' | 'postInlineReview' | 'listFindingComments'>;

export interface WorkerDeps {
  store: Store;
  github: WorkerGithub;
  reviewer: Pick<Reviewer, 'reviewFile'>;
  mailer: Mailer;
  queue: Pick<ReviewQueue, 'wakeAfter'>;
  config: Pick<Config, 'queueRetryLimit' | 'queueRetryDelaySeconds' | 'maxFilesPerReview' | 'reviewFileConcurrency' | 'botMention'> &
    Partial<Pick<Config, 'reviewContextChars'>>;
  logger: Logger;
  /** Set when REVIEW_VERIFY is on: each finding gets a second check before it is posted. */
  verifier?: Pick<Verifier, 'verify'>;
}

// The single check reads no repository files.
const NO_REPOSITORY = memorySnapshot({});

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface AlertInput {
  verdict: string;
  summary: string;
  hasCritical: boolean;
}

function alertEmail(run: ReviewRun, { verdict, summary, hasCritical }: AlertInput) {
  const subject = `CodeBeacon alert: PR #${run.prNumber} in ${run.repoName}`;
  const text = [
    'A recent pull request needs attention.',
    '',
    `Repository: ${run.repoName}`,
    `PR number: ${run.prNumber}`,
    `Author: ${run.prAuthor}`,
    `Verdict: ${verdict}`,
    `Critical issues found: ${hasCritical ? 'yes' : 'no'}`,
    `Summary: ${summary}`,
  ].join('\n');
  const html = `
    <h2>Pull request alert</h2>
    <p>A recent pull request needs attention.</p>
    <ul>
      <li><b>Repository:</b> ${escapeHtml(run.repoName)}</li>
      <li><b>PR number:</b> #${escapeHtml(run.prNumber)}</li>
      <li><b>Author:</b> ${escapeHtml(run.prAuthor)}</li>
      <li><b>Verdict:</b> ${escapeHtml(verdict)}</li>
      <li><b>Critical issues found:</b> ${hasCritical ? 'yes' : 'no'}</li>
    </ul>
    <p><b>Summary:</b> ${escapeHtml(summary)}</p>
  `;
  return { subject, text, html };
}

const failedCheck = (mention: string) => ({
  conclusion: 'neutral' as const,
  output: {
    title: 'Review could not be completed',
    summary: `CodeBeacon could not finish reviewing this commit. Push again or comment "${mention} review" to retry.`,
    annotations: [],
  },
});

/**
 * The pg-boss handler for review jobs. A review job carries only a run id; the
 * run row holds everything else and records how the attempt ended. A feedback
 * job only reads reactions and resolved threads (feedback/sync.ts).
 *
 * 1. Re-read the PR and skip runs that no longer matter (closed, draft, or
 *    a push whose commit is no longer the head: a newer run covers it).
 * 2. Load .codebeacon.yml from the base commit.
 * 3. Pick the files: everything in the PR, or for a push after an earlier
 *    review only what changed since that review (compare API).
 * 4. Review file by file, drop findings below the threshold or already
 *    reported, publish (inline review, check run, summary), save, alert.
 *
 * - transient failure (429, 5xx, network) with retries left: the run goes
 *   back to `queued` and the error is rethrown so pg-boss retries with
 *   backoff; a timer wakes the worker when the retry is due. Publishing is
 *   idempotent, so a retry never posts twice.
 * - any other failure, or the last retry: the run is `failed`, the check run
 *   (if any) ends `neutral`, and nothing else is posted or saved.
 */
export function createReviewWorker({ store, github, reviewer, mailer, queue, config, logger, verifier }: WorkerDeps) {
  // pg-boss delays retry n by up to retryDelay * 2^(n + 1) seconds (with jitter).
  const retryDueMs = (retryCount: number) => config.queueRetryDelaySeconds * 2 ** (retryCount + 1) * 1000 + 1000;

  async function sendAlerts(run: ReviewRun, verdict: string, summary: string, issues: Finding[]) {
    const hasCritical = issues.some((issue) => issue.severity === 'critical');
    if (verdict !== 'REQUEST_CHANGES' && !hasCritical) return;
    // Only the PR author, matched by GitHub's numeric id (stable across
    // renames), and only if they set an alert email.
    const recipients = run.prAuthorId ? await store.alertRecipients(run.prAuthorId) : [];
    const { subject, text, html } = alertEmail(run, { verdict, summary, hasCritical });
    await Promise.all(recipients.map((to) => mailer.sendAlertEmail(subject, text, html, to)));
  }

  /** Best effort: losing the cost record must not fail or retry a review. */
  async function saveCalls(runId: string, calls: CallRecord[], log: Logger) {
    try {
      await store.recordModelCalls(runId, calls);
    } catch (err) {
      log.warn({ err, calls: calls.length }, 'could not save the model calls');
    }
  }

  async function processFeedback(job: Job<ReviewJobData>, target: FeedbackTarget) {
    const log = logger.child({ jobId: job.id, repo: target.repoName, pr: target.prNumber });
    try {
      const comments = await syncFeedback({ github, store }, target);
      log.info({ comments }, 'feedback synced');
    } catch (error) {
      if (isRetryable(error) && job.retryCount < config.queueRetryLimit) {
        const dueMs = retryDueMs(job.retryCount);
        queue.wakeAfter(dueMs);
        log.warn({ err: error, retryInMs: dueMs }, 'transient failure; will retry the feedback sync');
        throw error;
      }
      log.error({ err: error }, 'feedback sync failed');
    }
  }

  /** Files to review and the commit they were compared against (null = the whole PR). */
  async function filesToReview(
    run: ReviewRun, octokit: OctokitLike, owner: string, repo: string, prFiles: PullRequestFile[], log: Logger,
  ): Promise<{ files: PullRequestFile[]; baseSha: string | null }> {
    if (run.trigger !== 'push') return { files: prFiles, baseSha: null };
    const last = await store.lastReviewedSha(run.repoName, run.prNumber, run.id);
    if (!last || last === run.commitSha) return { files: prFiles, baseSha: null };

    const comparison = await github.compareCommits(octokit, owner, repo, last, run.commitSha);
    if (!comparison || comparison.status !== 'ahead' || comparison.truncated) {
      log.info({ last, status: comparison?.status ?? 'not_found' }, 'cannot review incrementally; reviewing the whole pr');
      return { files: prFiles, baseSha: null };
    }
    // A merge from the base branch brings in files the PR doesn't change;
    // only files that are also in the PR's own diff count.
    const inPr = new Set(prFiles.map((f) => f.filename));
    return { files: comparison.files.filter((f) => inPr.has(f.filename)), baseSha: last };
  }

  async function processRun(job: Job<ReviewJobData>, runId: string) {
    const run = await store.startRun(runId);
    if (!run) {
      logger.info({ runId, jobId: job.id }, 'run already finished; nothing to do');
      return;
    }
    const log = logger.child({
      runId, deliveryId: run.deliveryId, repo: run.repoName, pr: run.prNumber, attempt: run.attempts, trigger: run.trigger,
    });
    log.info('review started');

    const [owner, repo] = run.repoName.split('/');
    let octokit: OctokitLike | null = null;
    let checkRunId = run.checkRunId;

    try {
      octokit = await github.getOctokit(run.installationId);
      const pr = await github.getPullRequest(octokit, owner, repo, run.prNumber);
      const skip = pr.state !== 'open' ? 'pr_closed'
        : run.trigger === 'push' && pr.draft ? 'draft'
          : run.trigger === 'push' && pr.headSha !== run.commitSha ? 'superseded'
            : null;
      if (skip) {
        await store.skipRun(runId, skip);
        log.info({ reason: skip, head: pr.headSha }, 'run skipped');
        return;
      }

      // The last chance to see what people made of earlier comments before more
      // are added. Best effort: the review matters more.
      await syncFeedback(
        { github, store }, { installationId: run.installationId, repoName: run.repoName, prNumber: run.prNumber }, octokit,
      ).catch((err) => log.warn({ err }, 'could not sync feedback before the review'));

      // From the base commit: a PR must not rewrite the rules of its own review.
      const { config: repoConfig, warnings } = parseRepoConfig(await github.getRepoConfigText(octokit, owner, repo, pr.baseSha));
      const prFiles = await github.listPullRequestFiles(octokit, owner, repo, run.prNumber);
      const { files, baseSha } = await filesToReview(run, octokit, owner, repo, prFiles, log);
      const selection = selectFiles(files, { ignore: repoConfig.ignore, maxFiles: config.maxFilesPerReview });
      if (selection.review.length === 0) {
        await store.skipRun(runId, 'no_reviewable_files');
        log.info({ skipped: selection.skipped.length }, 'nothing to review; run skipped');
        return;
      }

      if (checkRunId === null) {
        checkRunId = await github.startCheckRun(octokit, owner, repo, run.commitSha);
        if (checkRunId === null) log.warn('no checks permission; publishing without a check run');
        else await store.setCheckRunId(runId, checkRunId);
      }

      const client = octokit;
      const earlier = await store.earlierFindings(run.repoName, run.prNumber);
      const modelCalls: CallRecord[] = [];
      const result = await collectCalls(modelCalls, () => reviewFiles({
        files: selection.review,
        contentFor: (path) => github.getFileContent(client, owner, repo, path, run.commitSha),
        prTitle: pr.title,
        repoConfig,
        earlier,
        reviewer,
        concurrency: config.reviewFileConcurrency,
        contextMaxChars: config.reviewContextChars,
        verify: verifier && (async (finding, about) => {
          try {
            const verdict = await verifier.verify({
              filename: finding.file, line: finding.line, severity: finding.severity, message: finding.message,
              ...about, snapshot: NO_REPOSITORY,
            });
            log.info({ file: finding.file, line: finding.line, keep: verdict.keep, reason: verdict.reason }, 'finding checked');
            return verdict.keep;
          } catch (err) {
            // Fails open: a used-up quota must not retry the whole review.
            log.warn({ err, file: finding.file, line: finding.line }, 'verification failed; keeping the finding');
            return true;
          }
        }),
      })).finally(() => saveCalls(runId, modelCalls, log));

      const published = await publishReview({ github, store, logger: log }, {
        run: { ...run, checkRunId },
        octokit,
        baseSha,
        result,
        selection,
        maxFiles: config.maxFilesPerReview,
        repoConfig,
        configWarnings: warnings,
        lineMap: buildLineMap(prFiles),
      });

      const verdict = verdictFor(result.issues);
      const summary = result.fileSummaries.map((f) => `${f.filename}: ${f.summary}`).join('\n') || 'No summary.';
      const saved = await store.completeRun(runId, { verdict, summary, baseSha, issues: result.issues });
      log.info({
        reviewId: saved.id, files: selection.review.length, issues: saved.issueCount, inline: published.inline,
        repeats: result.repeats, unconfirmed: result.rejected.length, failedFiles: result.failedFiles.length, incremental: baseSha !== null,
      }, 'review done');

      await sendAlerts(run, verdict, summary, result.issues);
    } catch (error) {
      const message = errorMessage(error);
      if (isRetryable(error) && job.retryCount < config.queueRetryLimit) {
        await store.requeueRun(runId, message);
        const dueMs = retryDueMs(job.retryCount);
        queue.wakeAfter(dueMs);
        log.warn({ err: error, retryInMs: dueMs }, 'transient failure; will retry');
        throw error;
      }
      await store.failRun(runId, message);
      log.error({ err: error }, 'review failed');
      if (octokit && checkRunId !== null) {
        await github.finishCheckRun(octokit, owner, repo, checkRunId, failedCheck(config.botMention)).catch((err) => {
          log.warn({ err }, 'could not mark the check run as failed');
        });
      }
    }
  }

  return async function handleJobs(jobs: Job<ReviewJobData>[]): Promise<void> {
    for (const job of jobs) {
      if ('feedback' in job.data) await processFeedback(job, job.data.feedback);
      else await processRun(job, job.data.runId);
    }
  };
}
