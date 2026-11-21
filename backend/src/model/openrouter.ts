import { ModelHttpError, type ModelProvider } from './provider.js';

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const TIMEOUT_MS = 120_000;

interface ChatResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: number | string; message?: string };
}

function retryAfter(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

async function readBody(response: Response): Promise<ChatResponse | null> {
  const text = await response.text();
  try {
    return JSON.parse(text) as ChatResponse;
  } catch {
    return null;
  }
}

/**
 * Any model on OpenRouter through its OpenAI-compatible chat endpoint.
 *
 * `require_parameters` makes OpenRouter route only to endpoints that honour
 * the JSON schema instead of quietly dropping it; `data_collection: 'deny'`
 * skips endpoints that may train on the prompt, which holds other people's code.
 */
export function createOpenRouterProvider(
  { apiKey, baseUrl = DEFAULT_BASE_URL }: { apiKey: string; baseUrl?: string },
  { fetch: fetchImpl = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): ModelProvider {
  return {
    async generate({ model, system, prompt, schema, temperature }) {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-title': 'CodeBeacon',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          ...(temperature === undefined ? {} : { temperature }),
          response_format: schema
            ? { type: 'json_schema', json_schema: { name: 'review', strict: true, schema } }
            : { type: 'json_object' },
          provider: { require_parameters: true, data_collection: 'deny' },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      const body = await readBody(response);
      if (!response.ok || body?.error) {
        // OpenRouter can answer 200 with an error object when the upstream
        // provider failed; the code inside is the status that matters.
        const code = Number(body?.error?.code);
        const status = !response.ok ? response.status : Number.isInteger(code) && code >= 400 ? code : 502;
        const message = body?.error?.message ?? `OpenRouter answered ${response.status}`;
        throw new ModelHttpError(`openrouter ${status}: ${message}`, status, retryAfter(response));
      }

      const usage = body?.usage;
      return {
        text: body?.choices?.[0]?.message?.content ?? '',
        model,
        usage: usage ? { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 } : null,
      };
    },
  };
}
