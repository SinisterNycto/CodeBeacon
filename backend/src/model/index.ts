import { createGeminiProvider } from './gemini.js';
import { createGroqProvider } from './groq.js';
import type { Config } from '../config.js';
import type { ModelProvider } from './provider.js';

/** The provider named by `modelProvider` (MODEL_PROVIDER, or REVIEW_FALLBACK_PROVIDER for the fallback). */
export function createModelProvider(config: Pick<Config, 'modelProvider' | 'geminiApiKey' | 'groqApiKey'>): ModelProvider {
  switch (config.modelProvider) {
    case 'gemini':
      return createGeminiProvider({ apiKey: config.geminiApiKey });
    case 'groq':
      return createGroqProvider({ apiKey: config.groqApiKey });
  }
}
