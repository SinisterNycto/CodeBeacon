import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type GenerateContentParameters, type GenerateContentResponse } from '@google/genai';
import { createGeminiProvider, type GenAIClientLike } from './gemini.js';
import { isRetryable } from '../errors.js';

function fakeClient(respond: () => Partial<GenerateContentResponse> | Promise<Partial<GenerateContentResponse>>) {
  const calls: GenerateContentParameters[] = [];
  const client: GenAIClientLike = {
    models: {
      async generateContent(params) {
        calls.push(params);
        return (await respond()) as GenerateContentResponse;
      },
    },
  };
  return { client, calls };
}

test('sends the system prompt, json mime type and schema', async () => {
  const { client, calls } = fakeClient(() => ({ text: '{}' }));
  const schema = { type: 'object' };
  await createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 'sys', prompt: 'hi', schema });
  assert.equal(calls[0].model, 'm');
  assert.equal(calls[0].contents, 'hi');
  assert.equal(calls[0].config?.systemInstruction, 'sys');
  assert.equal(calls[0].config?.responseMimeType, 'application/json');
  assert.equal(calls[0].config?.responseJsonSchema, schema);
  assert.equal('temperature' in (calls[0].config ?? {}), false);
});

test('passes the temperature when one is given', async () => {
  const { client, calls } = fakeClient(() => ({ text: '{}' }));
  await createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 's', prompt: 'p', temperature: 0 });
  assert.equal(calls[0].config?.temperature, 0);
});

test('returns the text, the model and token usage', async () => {
  const { client } = fakeClient(() => ({
    text: '{"ok":true}',
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30 },
  }));
  const result = await createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.deepEqual(result, { text: '{"ok":true}', model: 'm', usage: { inputTokens: 120, outputTokens: 30 } });
});

test('thinking tokens are billed as output, so they are counted as output', async () => {
  const { client } = fakeClient(() => ({
    text: '{}',
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 400 },
  }));
  const result = await createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 430 });
});

test('usage is null when the response has none', async () => {
  const { client } = fakeClient(() => ({ text: '{}' }));
  const result = await createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 's', prompt: 'p' });
  assert.equal(result.usage, null);
});

test('an ApiError with status 429 passes through and is retryable', async () => {
  const { client } = fakeClient(() => { throw new ApiError({ message: 'quota', status: 429 }); });
  await assert.rejects(
    createGeminiProvider({ apiKey: 'k' }, { client }).generate({ model: 'm', system: 's', prompt: 'p' }),
    (error) => error instanceof ApiError && isRetryable(error),
  );
});
