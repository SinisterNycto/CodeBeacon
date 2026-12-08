import test from 'node:test';
import assert from 'node:assert/strict';
import { costUsd } from './pricing.js';

const million = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
const at = new Date('2026-12-07T00:00:00Z');

const close = (actual: number | null, expected: number) => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, `${actual} is not ${expected}`);
};

test('a known model is priced per million input and output tokens', () => {
  close(costUsd('openai/gpt-oss-120b', million, at), 1.04);
  close(costUsd('openai/gpt-oss-120b', { inputTokens: 2000, outputTokens: 500 }, at), 0.001015);
  close(costUsd('openai/gpt-oss-20b', million, at), 0.53);
  close(costUsd('gemini-3.8-flash', million, at), 4.5);
  close(costUsd('gemini-3.5-flash-lite', million, at), 2.8);
  close(costUsd('gemini-2.5-flash', million, at), 2.8);
});

test('the new gemini-3.8-flash price applies from 2027-01-01 UTC', () => {
  close(costUsd('gemini-3.8-flash', million, new Date('2026-12-31T23:59:59Z')), 4.5);
  close(costUsd('gemini-3.8-flash', million, new Date('2027-01-01T00:00:00Z')), 9);
});

test('an unknown model or missing usage has no cost, never zero', () => {
  assert.equal(costUsd('some/new-model', million, at), null);
  assert.equal(costUsd('toString', million, at), null);
  assert.equal(costUsd('openai/gpt-oss-120b', null, at), null);
});
