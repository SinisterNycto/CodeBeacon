import test from 'node:test';
import assert from 'node:assert/strict';
import { collectCalls, meterProvider, type CallRecord } from './meter.js';
import type { GenerateRequest, ModelProvider, TokenUsage } from './provider.js';

const request: GenerateRequest = { model: 'openai/gpt-oss-120b', system: 's', prompt: 'p' };
const answering = (usage: TokenUsage | null = { inputTokens: 2000, outputTokens: 500 }): ModelProvider => ({
  async generate({ model }) {
    return { text: '{}', model, usage };
  },
});

/** A clock that moves on by `step` ms every time it is read. */
function ticking(step: number) {
  let time = Date.parse('2026-12-07T00:00:00Z') - step;
  return () => (time += step);
}

test('a call is recorded with its tokens, latency and cost, and the answer is passed on', async () => {
  const calls: CallRecord[] = [];
  const provider = meterProvider(answering(), { provider: 'groq', purpose: 'review' }, { now: ticking(250) });
  const response = await collectCalls(calls, () => provider.generate(request));
  assert.equal(response.text, '{}');
  assert.deepEqual(calls, [{
    provider: 'groq', model: 'openai/gpt-oss-120b', purpose: 'review',
    inputTokens: 2000, outputTokens: 500, latencyMs: 250, ok: true, costUsd: 0.001015,
  }]);
});

test('without reported usage there are no tokens and no cost', async () => {
  const calls: CallRecord[] = [];
  const provider = meterProvider(answering(null), { provider: 'gemini', purpose: 'verify' });
  await collectCalls(calls, () => provider.generate(request));
  assert.equal(calls[0].purpose, 'verify');
  assert.equal(calls[0].inputTokens, null);
  assert.equal(calls[0].outputTokens, null);
  assert.equal(calls[0].costUsd, null);
});

test('a thrown call is recorded as failed and rethrown as the same object', async () => {
  const boom = Object.assign(new Error('quota'), { status: 429 });
  const calls: CallRecord[] = [];
  const provider = meterProvider(
    { async generate() { throw boom; } },
    { provider: 'groq', purpose: 'review' },
    { now: ticking(40) },
  );
  await assert.rejects(collectCalls(calls, () => provider.generate(request)), (error) => error === boom);
  assert.deepEqual(calls, [{
    provider: 'groq', model: 'openai/gpt-oss-120b', purpose: 'review',
    inputTokens: null, outputTokens: null, latencyMs: 40, ok: false, costUsd: null,
  }]);
});

test('outside a collecting scope nothing is recorded', async () => {
  const calls: CallRecord[] = [];
  const provider = meterProvider(answering(), { provider: 'groq', purpose: 'review' });
  await collectCalls(calls, async () => {});
  assert.equal((await provider.generate(request)).text, '{}');
  assert.deepEqual(calls, []);
});

test('two interleaved scopes keep their own calls', async () => {
  const waiting: Array<() => void> = [];
  const provider = meterProvider({
    async generate({ model }) {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return { text: model, model, usage: null };
    },
  }, { provider: 'groq', purpose: 'review' });

  const first: CallRecord[] = [];
  const second: CallRecord[] = [];
  const ask = (model: string) => provider.generate({ ...request, model });
  const a = collectCalls(first, async () => { await ask('a1'); await ask('a2'); });
  const b = collectCalls(second, async () => { await ask('b1'); await ask('b2'); });

  // Answer the newest request first, so the scopes finish out of order.
  let settled = false;
  const both = Promise.all([a, b]).then(() => { settled = true; });
  while (!settled) {
    waiting.pop()?.();
    await new Promise((resolve) => setImmediate(resolve));
  }
  await both;
  assert.deepEqual(first.map((c) => c.model), ['a1', 'a2']);
  assert.deepEqual(second.map((c) => c.model), ['b1', 'b2']);
});
