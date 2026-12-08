import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyUsage, reviewUsage } from './usage.js';
import type { CallRecord } from './meter.js';

const call = (overrides: Partial<CallRecord> = {}): CallRecord => ({
  provider: 'groq', model: 'openai/gpt-oss-120b', purpose: 'review',
  inputTokens: 100, outputTokens: 20, latencyMs: 900, ok: true, costUsd: 0.5, ...overrides,
});
const run = { startedAt: new Date('2026-12-07T10:00:00Z'), finishedAt: new Date('2026-12-07T10:00:01.500Z') };

test('the calls of a review are added up, with the failed and the unpriced ones', () => {
  const calls = [
    call(),
    call({ model: 'new-model', inputTokens: 7, outputTokens: 3, costUsd: null }),
    call({ ok: false, inputTokens: null, outputTokens: null, latencyMs: 50, costUsd: null }),
    call({ purpose: 'verify', costUsd: 0.25 }),
  ];
  assert.deepEqual(reviewUsage(calls, run), {
    calls: 4, inputTokens: 207, outputTokens: 43, costUsd: 0.75, unpricedCalls: 1,
    modelMs: 2750, runMs: 1500, models: ['new-model', 'openai/gpt-oss-120b'],
  });
});

test('with nothing priced the cost is unknown, not zero', () => {
  assert.equal(reviewUsage([call({ costUsd: null })], run)?.costUsd, null);
});

test('without a start and an end there is no run time', () => {
  assert.equal(reviewUsage([call()], { ...run, finishedAt: null })?.runMs, null);
  assert.equal(reviewUsage([call()], { ...run, startedAt: null })?.runMs, null);
});

test('a review without recorded calls has no usage', () => {
  assert.equal(reviewUsage([], run), null);
});

test('calls are grouped by UTC day, oldest first; a day with no priced call has no cost', () => {
  const at = (iso: string, costUsd: number | null) => ({ createdAt: new Date(iso), costUsd });
  assert.deepEqual(dailyUsage([
    at('2026-12-02T00:00:01Z', null),
    at('2026-12-01T23:59:59Z', 0.5),
    at('2026-12-01T01:00:00Z', 0.25),
    at('2026-12-01T02:00:00Z', null),
  ]), [
    { date: '2026-12-01', calls: 3, costUsd: 0.75 },
    { date: '2026-12-02', calls: 1, costUsd: null },
  ]);
});
