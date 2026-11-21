import { isRetryable } from '../errors.js';
import type { ModelProvider } from '../model/provider.js';

/** The provider won't answer again today (or without more credit): stop the run, keep what we have. */
export class QuotaExhaustedError extends Error {
  override name = 'QuotaExhaustedError';
}

export function isQuotaExhausted(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  if (status === 402) return true;
  if (status !== 429) return false;
  return /per.?day|daily/i.test(String((error as Error)?.message ?? ''));
}

interface ThrottleOptions {
  rpm: number;
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Keeps an eval run inside a provider's limits: calls start at most `rpm`
 * per minute; rate limits (honouring Retry-After), 5xx and network errors are
 * retried with exponential backoff. A daily quota is not worth waiting for.
 */
export function withThrottle(
  provider: ModelProvider,
  {
    rpm,
    retries = 4,
    baseDelayMs = 5000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
  }: ThrottleOptions,
): ModelProvider {
  const interval = 60_000 / rpm;
  let nextStart = -Infinity;

  async function slot() {
    const wait = nextStart - now();
    if (wait > 0) await sleep(wait);
    nextStart = Math.max(now(), nextStart) + interval;
  }

  return {
    async generate(request) {
      for (let attempt = 0; ; attempt++) {
        await slot();
        try {
          return await provider.generate(request);
        } catch (error) {
          if (isQuotaExhausted(error)) throw new QuotaExhaustedError((error as Error).message);
          if (!isRetryable(error) || attempt >= retries) throw error;
          const retryAfter = (error as { retryAfterSeconds?: number | null }).retryAfterSeconds;
          await sleep(retryAfter ? retryAfter * 1000 : baseDelayMs * 2 ** attempt);
        }
      }
    },
  };
}
