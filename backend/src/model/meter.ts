import { AsyncLocalStorage } from 'node:async_hooks';
import { costUsd } from './pricing.js';
import type { ModelProvider, TokenUsage } from './provider.js';

export interface CallRecord {
  provider: string;
  model: string;
  purpose: 'review' | 'verify';
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  ok: boolean;
  costUsd: number | null;
}

// Where the calls of the current run go. Async context keeps concurrent runs
// apart without passing a collector through the reviewer, verifier and engine.
const collector = new AsyncLocalStorage<CallRecord[]>();

/** Run `fn`, adding every metered call it makes to `into`. */
export function collectCalls<T>(into: CallRecord[], fn: () => Promise<T>): Promise<T> {
  return collector.run(into, fn);
}

/** Wrap a provider so each call is measured. Outside `collectCalls` nothing is kept. */
export function meterProvider(
  inner: ModelProvider,
  { provider, purpose }: Pick<CallRecord, 'provider' | 'purpose'>,
  { now = Date.now }: { now?: () => number } = {},
): ModelProvider {
  return {
    async generate(request) {
      const into = collector.getStore();
      const startedAt = now();
      const record = (ok: boolean, usage: TokenUsage | null) => {
        into?.push({
          provider,
          model: request.model,
          purpose,
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          latencyMs: Math.round(now() - startedAt),
          ok,
          costUsd: costUsd(request.model, usage, new Date(startedAt)),
        });
      };
      try {
        const response = await inner.generate(request);
        record(true, response.usage);
        return response;
      } catch (error) {
        record(false, null);
        throw error;
      }
    },
  };
}
