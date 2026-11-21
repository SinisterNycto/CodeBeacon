import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenRouterProvider } from './openrouter.js';
import { ModelHttpError } from './provider.js';
import { isRetryable } from '../errors.js';

interface Call { url: string; init: RequestInit; body: Record<string, any> }

function fakeFetch(respond: () => { status?: number; body: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    const { status = 200, body, headers = {} } = respond();
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const ok = { choices: [{ message: { content: '{"summary":"s","issues":[]}' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } };

test('sends system and user messages, a strict json schema and require_parameters', async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: ok }));
  const schema = { type: 'object' };
  await createOpenRouterProvider({ apiKey: 'or-key' }, { fetch }).generate({ model: 'vendor/model:free', system: 'sys', prompt: 'hi', schema, temperature: 0 });

  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get('authorization'), 'Bearer or-key');
  assert.equal(headers.get('x-title'), 'CodeBeacon');
  assert.ok(calls[0].init.signal, 'request has a timeout signal');

  const body = calls[0].body;
  assert.equal(body.model, 'vendor/model:free');
  assert.deepEqual(body.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'review', strict: true, schema } });
  assert.deepEqual(body.provider, { require_parameters: true, data_collection: 'deny' });
});

test('without a schema it asks for a plain json object', async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: ok }));
  await createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal('temperature' in calls[0].body, false);
});

test('returns the content, the model and token usage', async () => {
  const { fetch } = fakeFetch(() => ({ body: ok }));
  const result = await createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.deepEqual(result, { text: '{"summary":"s","issues":[]}', model: 'm', usage: { inputTokens: 100, outputTokens: 20 } });
});

test('missing content is an empty string and missing usage is null', async () => {
  const { fetch } = fakeFetch(() => ({ body: { choices: [{ message: {} }] } }));
  const result = await createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.equal(result.text, '');
  assert.equal(result.usage, null);
});

test('a 429 answer is a retryable error that keeps retry-after', async () => {
  const { fetch } = fakeFetch(() => ({
    status: 429,
    body: { error: { code: 429, message: 'Rate limit exceeded: free-models-per-min' } },
    headers: { 'retry-after': '12' },
  }));
  await assert.rejects(
    createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' }),
    (error) =>
      error instanceof ModelHttpError &&
      error.status === 429 &&
      error.retryAfterSeconds === 12 &&
      /free-models-per-min/.test(error.message) &&
      isRetryable(error),
  );
});

test('a 200 with an error body throws with that code', async () => {
  const { fetch } = fakeFetch(() => ({ body: { error: { code: 502, message: 'upstream provider failed' } } }));
  await assert.rejects(
    createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' }),
    (error) => error instanceof ModelHttpError && error.status === 502 && isRetryable(error),
  );
});

test('a 400 is not retryable', async () => {
  const { fetch } = fakeFetch(() => ({ status: 400, body: { error: { code: 400, message: 'bad schema' } } }));
  await assert.rejects(
    createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' }),
    (error) => error instanceof ModelHttpError && error.status === 400 && !isRetryable(error),
  );
});

test('a non-json error page still becomes an error with the http status', async () => {
  const { fetch } = fakeFetch(() => ({ status: 503, body: '<html>busy</html>' }));
  await assert.rejects(
    createOpenRouterProvider({ apiKey: 'k' }, { fetch }).generate({ model: 'm', system: 's', prompt: 'p' }),
    (error) => error instanceof ModelHttpError && error.status === 503,
  );
});
