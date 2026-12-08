import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroqProvider } from './groq.js';
import { ModelHttpError } from './provider.js';
import { isRetryable, ReviewParseError } from '../errors.js';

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
const ask = { model: 'openai/gpt-oss-120b', system: 's', prompt: 'p' };

test('sends system and user messages and a strict json schema', async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: ok }));
  const schema = { type: 'object' };
  await createGroqProvider({ apiKey: 'gsk_test' }, { fetch }).generate({ ...ask, system: 'sys', prompt: 'hi', schema, temperature: 0 });

  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer gsk_test');
  assert.ok(calls[0].init.signal, 'request has a timeout signal');

  const body = calls[0].body;
  assert.equal(body.model, 'openai/gpt-oss-120b');
  assert.deepEqual(body.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'review', strict: true, schema } });
});

test('without a schema it asks for a plain json object and leaves temperature alone', async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: ok }));
  await createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask);
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal('temperature' in calls[0].body, false);
});

test('returns the content, the model and token usage', async () => {
  const { fetch } = fakeFetch(() => ({ body: ok }));
  const result = await createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask);
  assert.deepEqual(result, { text: '{"summary":"s","issues":[]}', model: 'openai/gpt-oss-120b', usage: { inputTokens: 100, outputTokens: 20 } });
});

test('missing content is an empty string and missing usage is null', async () => {
  const { fetch } = fakeFetch(() => ({ body: { choices: [{ message: {} }] } }));
  const result = await createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask);
  assert.equal(result.text, '');
  assert.equal(result.usage, null);
});

test('a 429 is a retryable error that keeps retry-after and the message', async () => {
  const { fetch } = fakeFetch(() => ({
    status: 429,
    body: { error: { message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000', type: 'tokens', code: 'rate_limit_exceeded' } },
    headers: { 'retry-after': '12' },
  }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) =>
      error instanceof ModelHttpError && error.status === 429 && error.retryAfterSeconds === 12 &&
      /tokens per minute/.test(error.message) && isRetryable(error),
  );
});

test('output that fails the schema (json_validate_failed) is an unreadable answer, not a failed run', async () => {
  const { fetch } = fakeFetch(() => ({
    status: 400,
    body: { error: { message: 'Generated JSON does not match the expected schema.', type: 'invalid_request_error', code: 'json_validate_failed' } },
  }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) => error instanceof ReviewParseError && !isRetryable(error),
  );
});

test('a request that is not strict sends no response format; the caller checks the answer', async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: ok }));
  await createGroqProvider({ apiKey: 'k' }, { fetch }).generate({ ...ask, schema: { type: 'object' }, strict: false });
  assert.equal(calls[0].body.response_format, undefined);
});

test('an empty answer whose reasoning ends in a json object uses that object', async () => {
  // gpt-oss sometimes writes its final answer at the end of its reasoning.
  const reasoning = 'Need the caller. Let\'s request it.{"action":"need_file","argument":"a.py","start_line":70}';
  const { fetch } = fakeFetch(() => ({ body: { choices: [{ message: { content: '', reasoning } }] } }));
  const answer = await createGroqProvider({ apiKey: 'k' }, { fetch }).generate({ ...ask, strict: false });
  assert.equal(answer.text, '{"action":"need_file","argument":"a.py","start_line":70}');
});

test('an empty answer with reasoning that does not end in json stays empty', async () => {
  const { fetch } = fakeFetch(() => ({ body: { choices: [{ message: { content: '', reasoning: 'thinking {"a": 1} more thinking' } }] } }));
  const answer = await createGroqProvider({ apiKey: 'k' }, { fetch }).generate({ ...ask, strict: false });
  assert.equal(answer.text, '');
});

test('an unreadable answer keeps the start of what the model generated, for diagnosis', async () => {
  const generated = 'x'.repeat(1000);
  const { fetch } = fakeFetch(() => ({
    status: 400,
    body: { error: { message: 'Failed to validate JSON.', code: 'json_validate_failed', failed_generation: generated } },
  }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) => error instanceof ReviewParseError && error.message.includes('generated: ' + 'x'.repeat(300)) && !error.message.includes('x'.repeat(301)),
  );
});

test('a model that tries to call a tool it was not given is an unreadable answer', async () => {
  const { fetch } = fakeFetch(() => ({
    status: 400,
    body: { error: { message: 'Tool choice is none, but model called a tool', type: 'invalid_request_error', code: 'tool_use_failed' } },
  }));
  await assert.rejects(createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask), (error) => error instanceof ReviewParseError);
});

test('another 400 is a plain error that is not retried', async () => {
  const { fetch } = fakeFetch(() => ({ status: 400, body: { error: { message: 'bad schema', code: 'invalid_request_error' } } }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) => error instanceof ModelHttpError && error.status === 400 && !isRetryable(error),
  );
});

test('a 200 with an error body still throws', async () => {
  const { fetch } = fakeFetch(() => ({ body: { error: { message: 'upstream failed' } } }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) => error instanceof ModelHttpError && error.status === 502 && isRetryable(error),
  );
});

test('a non-json error page still becomes an error with the http status', async () => {
  const { fetch } = fakeFetch(() => ({ status: 503, body: '<html>busy</html>' }));
  await assert.rejects(
    createGroqProvider({ apiKey: 'k' }, { fetch }).generate(ask),
    (error) => error instanceof ModelHttpError && error.status === 503,
  );
});
