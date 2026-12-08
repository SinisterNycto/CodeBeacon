import type { CallRecord } from './meter.js';

/** What the model calls behind one review added up to. */
export interface ReviewUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Of the priced calls; null when none could be priced. */
  costUsd: number | null;
  /** Successful calls without a cost, so missing from `costUsd`. */
  unpricedCalls: number;
  /** The calls added up. Files run in parallel, so this can exceed `runMs`. */
  modelMs: number;
  /** Wall time of the run's last attempt. */
  runMs: number | null;
  models: string[];
}

export interface ModelUsage {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  avgLatencyMs: number;
}

export interface UsageStats {
  /** Reviews with recorded calls. */
  reviews: number;
  /** These and the totals below include runs that never became a review. */
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedCalls: number;
  byModel: ModelUsage[];
}

/** Calls of one provider and model that all succeeded or all failed. */
export interface CallGroup {
  provider: string;
  model: string;
  ok: boolean;
  calls: number;
  /** How many of them have a cost. */
  priced: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
}

export function reviewUsage(
  calls: Array<Omit<CallRecord, 'purpose' | 'provider'>>,
  run: { startedAt: Date | null; finishedAt: Date | null },
): ReviewUsage | null {
  if (calls.length === 0) return null;
  const usage: ReviewUsage = {
    calls: calls.length, inputTokens: 0, outputTokens: 0, costUsd: null, unpricedCalls: 0, modelMs: 0,
    runMs: run.startedAt && run.finishedAt ? run.finishedAt.getTime() - run.startedAt.getTime() : null,
    models: [...new Set(calls.map((call) => call.model))].sort(),
  };
  for (const call of calls) {
    usage.inputTokens += call.inputTokens ?? 0;
    usage.outputTokens += call.outputTokens ?? 0;
    usage.modelMs += call.latencyMs;
    if (call.costUsd !== null) usage.costUsd = (usage.costUsd ?? 0) + call.costUsd;
    else if (call.ok) usage.unpricedCalls += 1;
  }
  return usage;
}

export interface DailyUsage {
  /** UTC, YYYY-MM-DD. */
  date: string;
  calls: number;
  /** Of the priced calls; null when none that day could be priced. */
  costUsd: number | null;
}

export function dailyUsage(calls: Array<{ createdAt: Date; costUsd: number | null }>): DailyUsage[] {
  const days = new Map<string, DailyUsage>();
  for (const call of calls) {
    const date = call.createdAt.toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, calls: 0, costUsd: null };
    day.calls += 1;
    if (call.costUsd !== null) day.costUsd = (day.costUsd ?? 0) + call.costUsd;
    days.set(date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function summarizeUsage(groups: CallGroup[], reviews: number): UsageStats {
  const stats: UsageStats = {
    reviews, calls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0, byModel: [],
  };
  const models = new Map<string, Omit<CallGroup, 'ok'>>();
  for (const { ok, ...group } of groups) {
    stats.calls += group.calls;
    if (!ok) stats.failedCalls += group.calls;
    else stats.unpricedCalls += group.calls - group.priced;
    stats.inputTokens += group.inputTokens;
    stats.outputTokens += group.outputTokens;
    stats.costUsd += group.costUsd;

    const key = JSON.stringify([group.provider, group.model]);
    const total = models.get(key);
    if (!total) {
      models.set(key, group);
      continue;
    }
    total.calls += group.calls;
    total.priced += group.priced;
    total.inputTokens += group.inputTokens;
    total.outputTokens += group.outputTokens;
    total.costUsd += group.costUsd;
    total.latencyMs += group.latencyMs;
  }
  stats.byModel = [...models.keys()].sort().map((key) => {
    const { provider, model, calls, priced, inputTokens, outputTokens, costUsd, latencyMs } = models.get(key)!;
    return {
      provider, model, calls, inputTokens, outputTokens,
      costUsd: priced ? costUsd : null,
      avgLatencyMs: Math.round(latencyMs / calls),
    };
  });
  return stats;
}
