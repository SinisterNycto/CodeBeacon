import type { Job } from 'pg-boss';
import { errorMessage, isRetryable } from '../errors.js';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type { Github, Mailer, ReviewResult, ReviewRun, Reviewer, Store } from '../types.js';
import type { ReviewQueue } from './reviewQueue.js';

export interface ReviewJobData {
  runId: string;
}

export interface WorkerDeps {
  store: Store;
  github: Pick<Github, 'getOctokit' | 'getPRFiles' | 'postReviewComments'>;
  reviewer: Pick<Reviewer, 'reviewPRDiff'>;
  mailer: Mailer;
  queue: Pick<ReviewQueue, 'wakeAfter'>;
  config: Pick<Config, 'queueRetryLimit' | 'queueRetryDelaySeconds'>;
  logger: Logger;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function alertEmail(run: ReviewRun, review: ReviewResult, hasCritical: boolean) {
  const subject = `CodeBeacon alert: PR #${run.prNumber} in ${run.repoName}`;
  const text = [
    'A recent pull request needs attention.',
    '',
    `Repository: ${run.repoName}`,
    `PR number: ${run.prNumber}`,
    `Author: ${run.prAuthor}`,
    `Verdict: ${review.verdict}`,
    `Critical issues found: ${hasCritical ? 'yes' : 'no'}`,
    `Summary: ${review.summary}`,
  ].join('\n');
  const html = `
    <h2>Pull request alert</h2>
    <p>A recent pull request needs attention.</p>
    <ul>
      <li><b>Repository:</b> ${escapeHtml(run.repoName)}</li>
      <li><b>PR number:</b> #${escapeHtml(run.prNumber)}</li>
      <li><b>Author:</b> ${escapeHtml(run.prAuthor)}</li>
      <li><b>Verdict:</b> ${escapeHtml(review.verdict)}</li>
      <li><b>Critical issues found:</b> ${hasCritical ? 'yes' : 'no'}</li>
    </ul>
    <p><b>Summary:</b> ${escapeHtml(review.summary)}</p>
  `;
  return { subject, text, html };
}

/**
 * The pg-boss handler for review jobs. Each job carries only a run id; the
 * run row holds everything else and records how the attempt ended.
 *
 * - transient failure (429, 5xx, network) with retries left: the run goes
 *   back to `queued` and the error is rethrown so pg-boss retries with
 *   backoff; a timer wakes the worker when the retry is due.
 * - any other failure, or the last retry: the run is `failed` and the job
 *   completes. Nothing is posted to GitHub and no review is saved.
 */
export function createReviewWorker({ store, github, reviewer, mailer, queue, config, logger }: WorkerDeps) {
  // pg-boss delays retry n by up to retryDelay * 2^(n + 1) seconds (with jitter).
  const retryDueMs = (retryCount: number) => config.queueRetryDelaySeconds * 2 ** (retryCount + 1) * 1000 + 1000;

  async function sendAlerts(run: ReviewRun, review: ReviewResult) {
    const hasCritical = review.issues.some((issue) => issue.severity === 'critical');
    if (review.verdict !== 'REQUEST_CHANGES' && !hasCritical) return;
    // Only the PR author, matched by GitHub's numeric id (stable across
    // renames), and only if they set an alert email.
    const recipients = run.prAuthorId ? await store.alertRecipients(run.prAuthorId) : [];
    const { subject, text, html } = alertEmail(run, review, hasCritical);
    await Promise.all(recipients.map((to) => mailer.sendAlertEmail(subject, text, html, to)));
  }

  async function processJob(job: Job<ReviewJobData>) {
    const { runId } = job.data;
    const run = await store.startRun(runId);
    if (!run) {
      logger.info({ runId, jobId: job.id }, 'run already finished; nothing to do');
      return;
    }
    const log = logger.child({
      runId, deliveryId: run.deliveryId, repo: run.repoName, pr: run.prNumber, attempt: run.attempts,
    });
    log.info('review started');

    try {
      const [owner, repo] = run.repoName.split('/');
      const octokit = await github.getOctokit(run.installationId);
      const { text: diff, lineMap } = await github.getPRFiles(octokit, owner, repo, run.prNumber);
      if (!diff.trim()) {
        await store.skipRun(runId, 'empty_diff');
        log.info('empty diff; run skipped');
        return;
      }

      const review = await reviewer.reviewPRDiff(diff);
      await github.postReviewComments(octokit, owner, repo, run.prNumber, run.commitSha, review, lineMap);
      const saved = await store.completeRun(runId, {
        verdict: review.verdict,
        summary: review.summary,
        issues: review.issues.map(({ file, line, severity, message }) => ({ file, line, severity, message })),
      });
      log.info({ reviewId: saved.id, issues: saved.issueCount, verdict: saved.verdict }, 'review done');

      await sendAlerts(run, review);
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
    }
  }

  return async function handleJobs(jobs: Job<ReviewJobData>[]): Promise<void> {
    for (const job of jobs) await processJob(job);
  };
}
