import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheMissError, withCache } from './cache.js';
import type { GenerateRequest, ModelProvider } from '../model/provider.js';
import { ReviewParseError } from '../errors.js';

function counting(answers: string[]) {
  const calls: GenerateRequest[] = [];
  const provider: ModelProvider = {
    async generate(request) {
      calls.push(request);
      return { text: answers[calls.length - 1] ?? 'x', model: request.model, usage: { inputTokens: 5, outputTokens: 1 } };
    },
  };
  return { provider, calls };
}

const req: GenerateRequest = { model: 'm', system: 's', prompt: 'p', schema: { type: 'object' }, temperature: 0 };

test('record then replay gives the same answers without calling the provider', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  const live = counting(['one', 'two']);
  const recorder = withCache(live.provider, { dir, mode: 'record' });
  assert.equal((await recorder.generate(req)).text, 'one');
  assert.equal((await recorder.generate({ ...req, prompt: 'q' })).text, 'two');
  assert.equal(live.calls.length, 2);

  const offline = counting([]);
  const replayer = withCache(offline.provider, { dir, mode: 'replay' });
  assert.deepEqual(await replayer.generate(req), { text: 'one', model: 'm', usage: { inputTokens: 5, outputTokens: 1 } });
  assert.equal((await replayer.generate({ ...req, prompt: 'q' })).text, 'two');
  assert.equal(offline.calls.length, 0);
});

test('a second identical request in one run gets its own entry, so a retry is a fresh call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  const live = counting(['garbage', 'good']);
  const recorder = withCache(live.provider, { dir, mode: 'record' });
  assert.equal((await recorder.generate(req)).text, 'garbage');
  assert.equal((await recorder.generate(req)).text, 'good');
  assert.equal(live.calls.length, 2);
  assert.equal(readdirSync(dir).length, 2);

  // A new run replays both, in order.
  const replayer = withCache(counting([]).provider, { dir, mode: 'replay' });
  assert.equal((await replayer.generate(req)).text, 'garbage');
  assert.equal((await replayer.generate(req)).text, 'good');
});

test('record mode answers from the cache when it can and only asks for what is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  await withCache(counting(['first']).provider, { dir, mode: 'record' }).generate(req);
  const live = counting(['second']);
  const resumed = withCache(live.provider, { dir, mode: 'record' });
  assert.equal((await resumed.generate(req)).text, 'first');
  assert.equal((await resumed.generate({ ...req, prompt: 'new' })).text, 'second');
  assert.equal(live.calls.length, 1);
});

test('the key depends on model, prompts, schema and temperature', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  const live = counting([]);
  const recorder = withCache(live.provider, { dir, mode: 'record' });
  for (const r of [req, { ...req, model: 'n' }, { ...req, system: 't' }, { ...req, schema: {} }, { ...req, temperature: 1 }]) await recorder.generate(r);
  assert.equal(live.calls.length, 5);
});

test('a strict request keeps the key it had before strict existed; a loose one gets its own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  const live = counting(['a', 'b']);
  await withCache(live.provider, { dir, mode: 'record' }).generate(req);
  const nextRun = withCache(live.provider, { dir, mode: 'record' });
  assert.equal((await nextRun.generate({ ...req, strict: true })).text, 'a');
  assert.equal((await nextRun.generate({ ...req, strict: false })).text, 'b');
  assert.equal(live.calls.length, 2);
});

test('entries hold the answer, not the prompt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  await withCache(counting(['ans']).provider, { dir, mode: 'record' }).generate({ ...req, prompt: 'SECRET-PROMPT-TEXT' });
  const [file] = readdirSync(dir);
  const text = readFileSync(join(dir, file), 'utf8');
  assert.ok(!text.includes('SECRET-PROMPT-TEXT'));
  assert.ok(text.includes('"ans"'));
});

test('a replay miss throws CacheMissError and errors are never cached', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  await assert.rejects(withCache(counting([]).provider, { dir, mode: 'replay' }).generate(req), CacheMissError);
  const failing: ModelProvider = { async generate() { throw Object.assign(new Error('busy'), { status: 503 }); } };
  await assert.rejects(withCache(failing, { dir, mode: 'record' }).generate(req), /busy/);
  assert.equal(readdirSync(dir).length, 0);
});

test('an unreadable answer is recorded too, so reruns and replays fail the same way without asking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-'));
  let calls = 0;
  const unreadable: ModelProvider = { async generate() { calls++; throw new ReviewParseError('groq: json_validate_failed'); } };
  await assert.rejects(withCache(unreadable, { dir, mode: 'record' }).generate(req), ReviewParseError);
  assert.equal(readdirSync(dir).length, 1);

  await assert.rejects(withCache(unreadable, { dir, mode: 'record' }).generate(req), ReviewParseError);
  await assert.rejects(withCache(counting([]).provider, { dir, mode: 'replay' }).generate(req), /json_validate_failed/);
  assert.equal(calls, 1);
});
