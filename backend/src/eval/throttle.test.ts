import test from 'node:test';
import assert from 'node:assert/strict';
import { isQuotaExhausted, QuotaExhaustedError, withThrottle } from './throttle.js';
import { ModelHttpError, type ModelProvider } from '../model/provider.js';

const req = { model: 'm', system: 's', prompt: 'p' };
const ok = { text: '{}', model: 'm', usage: null };

function clock() {
  let now = 0;
  const waits: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => { waits.push(ms); now += ms; },
    waits,
  };
}

test('calls are spaced by the requests-per-minute limit', async () => {
  const c = clock();
  const provider: ModelProvider = { async generate() { return ok; } };
  const throttled = withThrottle(provider, { rpm: 20, sleep: c.sleep, now: c.now });
  await throttled.generate(req);
  await throttled.generate(req);
  await throttled.generate(req);
  assert.deepEqual(c.waits, [3000, 3000]);
});

test('a 429 is retried after retry-after, then succeeds', async () => {
  const c = clock();
  let n = 0;
  const provider: ModelProvider = {
    async generate() {
      if (n++ === 0) throw new ModelHttpError('groq 429: Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000', 429, 7);
      return ok;
    },
  };
  assert.deepEqual(await withThrottle(provider, { rpm: 600, sleep: c.sleep, now: c.now }).generate(req), ok);
  assert.ok(c.waits.includes(7000));
});

test('5xx errors back off and give up after the retry limit', async () => {
  const c = clock();
  let n = 0;
  const provider: ModelProvider = { async generate() { n++; throw Object.assign(new Error('busy'), { status: 503 }); } };
  await assert.rejects(withThrottle(provider, { rpm: 600, retries: 2, baseDelayMs: 1000, sleep: c.sleep, now: c.now }).generate(req), /busy/);
  assert.equal(n, 3);
  assert.ok(c.waits.includes(1000) && c.waits.includes(2000));
});

test('a used-up daily quota stops at once', async () => {
  let n = 0;
  const provider: ModelProvider = {
    async generate() { n++; throw new ModelHttpError('groq 429: Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000, Used 199500', 429); },
  };
  await assert.rejects(withThrottle(provider, { rpm: 600, sleep: async () => {} }).generate(req), QuotaExhaustedError);
  assert.equal(n, 1);
});

test('a 400 is not retried', async () => {
  let n = 0;
  const provider: ModelProvider = { async generate() { n++; throw new ModelHttpError('bad', 400); } };
  await assert.rejects(withThrottle(provider, { rpm: 600, sleep: async () => {} }).generate(req), /bad/);
  assert.equal(n, 1);
});

test('isQuotaExhausted recognises daily limits and missing credit', () => {
  assert.ok(isQuotaExhausted(new ModelHttpError('Rate limit reached for model `m` on requests per day (RPD): Limit 1000', 429)));
  assert.ok(isQuotaExhausted(new ModelHttpError('Rate limit reached for model `m` on tokens per day (TPD): Limit 200000', 429)));
  assert.ok(isQuotaExhausted(Object.assign(new Error('Quota exceeded for metric generate_requests_per_model_per_day'), { status: 429 })));
  assert.ok(isQuotaExhausted(new ModelHttpError('Insufficient credits', 402)));
  assert.ok(!isQuotaExhausted(new ModelHttpError('Rate limit reached for model `m` on tokens per minute (TPM): Limit 8000', 429)));
});
