import { PgBoss, type SendOptions } from 'pg-boss';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';

export const QUEUE_NAME = 'review';

// pg-boss's own housekeeping. Every pass is a query, so keep them rare: a
// query every minute would stop a serverless database from ever sleeping.
const HOUSEKEEPING_SECONDS = 15 * 60;

/** The part of PgBoss the review queue uses; tests pass a fake. */
export interface BossLike {
  send(name: string, data: object | null, options?: SendOptions): Promise<string | null>;
  notifyWorker(workerId: string): void;
}

export function createBoss(config: Pick<Config, 'databaseUrl'>, logger: Logger): PgBoss {
  const boss = new PgBoss({
    connectionString: config.databaseUrl,
    schedule: false,
    superviseIntervalSeconds: HOUSEKEEPING_SECONDS,
    monitorIntervalSeconds: HOUSEKEEPING_SECONDS,
    queueCacheIntervalSeconds: HOUSEKEEPING_SECONDS,
  });
  boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));
  boss.on('warning', (warning) => logger.warn({ warning }, 'pg-boss warning'));
  return boss;
}

/**
 * Create the review queue, or bring its retry policy up to date. A job that
 * stays active for 10 minutes (the process died mid-review) is retried.
 */
export async function ensureQueue(
  boss: PgBoss,
  config: Pick<Config, 'queueRetryLimit' | 'queueRetryDelaySeconds'>,
): Promise<void> {
  const policy = {
    retryLimit: config.queueRetryLimit,
    retryDelay: config.queueRetryDelaySeconds,
    retryBackoff: true,
    expireInSeconds: 10 * 60,
  };
  if (await boss.getQueue(QUEUE_NAME)) await boss.updateQueue(QUEUE_NAME, policy);
  else await boss.createQueue(QUEUE_NAME, policy);
}
