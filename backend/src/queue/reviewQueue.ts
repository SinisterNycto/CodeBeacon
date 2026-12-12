import { QUEUE_NAME, type BossLike } from './boss.js';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type { AdmitOutcome, FeedbackTarget, RunInput, Store } from '../types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Longer than every retry put together: four 10 minute attempts plus backoff.
const ABANDONED_AFTER_MS = 60 * 60 * 1000;

export interface ReviewQueue {
  /** Admit a delivery; a queued run and its job commit together. */
  enqueue(input: RunInput): Promise<{ outcome: AdmitOutcome; runId: string }>;
  /** Queue a feedback sync. It has no run row: doing it twice does no harm. */
  enqueueFeedback(target: FeedbackTarget): Promise<void>;
  /** The worker to wake; set once `boss.work` has returned its id. */
  attach(workerId: string): void;
  /** Wake the worker after `ms`, when a retry becomes due. */
  wakeAfter(ms: number): void;
  close(): void;
}

export function createReviewQueue(
  { store, boss, config, logger, now = Date.now }:
  { store: Store; boss: BossLike; config: Pick<Config, 'maxReviewsPerInstallationPerDay'>; logger: Logger; now?: () => number },
): ReviewQueue {
  let workerId: string | null = null;
  const timers = new Set<NodeJS.Timeout>();

  function wake() {
    if (workerId) boss.notifyWorker(workerId);
  }

  return {
    async enqueue(input) {
      const limit = {
        dailyLimit: config.maxReviewsPerInstallationPerDay,
        since: new Date(now() - DAY_MS),
        staleBefore: new Date(now() - ABANDONED_AFTER_MS),
      };
      const { outcome, run } = await store.admitRun(input, limit, async (admitted, db) => {
        const jobId = await boss.send(QUEUE_NAME, { runId: admitted.id }, db ? { db } : {});
        if (!jobId) throw new Error(`review job was not created for run ${admitted.id}`);
      });
      if (outcome === 'skipped') logger.warn({ runId: run.id, installationId: input.installationId }, 'daily review limit reached; run skipped');
      // Only after the transaction committed, or the worker could miss the job.
      if (outcome === 'queued') wake();
      return { outcome, runId: run.id };
    },

    async enqueueFeedback(target) {
      const jobId = await boss.send(QUEUE_NAME, { feedback: target });
      if (!jobId) throw new Error(`feedback job was not created for ${target.repoName}#${target.prNumber}`);
      wake();
    },

    attach(id) {
      workerId = id;
    },

    wakeAfter(ms) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        wake();
      }, ms);
      timer.unref?.();
      timers.add(timer);
    },

    close() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
