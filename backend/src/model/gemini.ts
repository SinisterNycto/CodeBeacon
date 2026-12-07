import { GoogleGenAI } from '@google/genai';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type { ModelProvider } from './provider.js';

/** The part of the @google/genai client we use; tests pass a fake. */
export interface GenAIClientLike {
  models: { generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse> };
}

/**
 * Gemini through @google/genai. Errors are passed through unchanged: the SDK's
 * ApiError carries `status`, which `isRetryable` reads.
 */
export function createGeminiProvider(
  { apiKey }: { apiKey: string },
  { client }: { client?: GenAIClientLike } = {},
): ModelProvider {
  const genai: GenAIClientLike = client ?? new GoogleGenAI({ apiKey });

  return {
    async generate({ model, system, prompt, schema, temperature }) {
      const response = await genai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: system,
          responseMimeType: 'application/json',
          ...(schema ? { responseJsonSchema: schema } : {}),
          ...(temperature === undefined ? {} : { temperature }),
        },
      });
      const usage = response.usageMetadata;
      return {
        text: response.text ?? '',
        model,
        // Thinking tokens are billed as output but reported on their own.
        usage: usage
          ? { inputTokens: usage.promptTokenCount ?? 0, outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) }
          : null,
      };
    },
  };
}
