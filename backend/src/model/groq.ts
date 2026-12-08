import { ModelHttpError, type ModelProvider } from './provider.js';
import { ReviewParseError } from '../errors.js';

const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
const TIMEOUT_MS = 120_000;

interface ChatResponse {
  choices?: Array<{ message?: { content?: string | null; reasoning?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: string; message?: string; failed_generation?: string };
}

/**
 * gpt-oss sometimes ends its reasoning with the answer and leaves the content
 * empty. Take a JSON object only if it is the very end of the reasoning.
 */
function answerFromReasoning(reasoning: string): string {
  const text = reasoning.trimEnd();
  if (!text.endsWith('}')) return '';
  for (let at = text.lastIndexOf('{'); at >= 0; at = text.lastIndexOf('{', at - 1)) {
    const candidate = text.slice(at);
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return candidate;
    } catch {
      // not the start of the object yet; try an earlier brace
    }
  }
  return '';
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
 * Groq's OpenAI-compatible chat endpoint, with strict JSON schema output
 * (constrained decoding on the models that support it, such as gpt-oss).
 */
export function createGroqProvider(
  { apiKey, baseUrl = DEFAULT_BASE_URL }: { apiKey: string; baseUrl?: string },
  { fetch: fetchImpl = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): ModelProvider {
  return {
    async generate({ model, system, prompt, schema, temperature, strict = true }) {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          ...(temperature === undefined ? {} : { temperature }),
          // Loose requests send no format: Groq would reject an empty content
          // before we could read the answer out of the reasoning.
          ...(strict
            ? { response_format: schema ? { type: 'json_schema', json_schema: { name: 'review', strict: true, schema } } : { type: 'json_object' } }
            : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      const body = await readBody(response);
      if (!response.ok || body?.error) {
        const message = body?.error?.message ?? `Groq answered ${response.status}`;
        // The model's output didn't fit the schema: the same as unreadable
        // JSON, so the reviewer asks once more and then skips the file.
        // gpt-oss sometimes reaches for a function call of its own instead.
        const code = body?.error?.code;
        if (code === 'json_validate_failed' || code === 'tool_use_failed') {
          const generated = body?.error?.failed_generation;
          throw new ReviewParseError(`groq: ${message}${generated ? ` generated: ${generated.slice(0, 300)}` : ''}`);
        }
        const status = response.ok ? 502 : response.status;
        throw new ModelHttpError(`groq ${status}: ${message}`, status, retryAfter(response));
      }

      const usage = body?.usage;
      const message = body?.choices?.[0]?.message;
      const content = message?.content ?? '';
      return {
        text: content || (strict ? '' : answerFromReasoning(message?.reasoning ?? '')),
        model,
        usage: usage ? { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 } : null,
      };
    },
  };
}
