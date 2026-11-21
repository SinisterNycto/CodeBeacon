import { createGeminiProvider } from './gemini.js';
import { createGroqProvider } from './groq.js';
import type { Config } from '../config.js';
import type { ModelProvider } from './provider.js';

/** The provider named by MODEL_PROVIDER. */
export function createModelProvider(config: Pick<Config, 'modelProvider' | 'geminiApiKey' | 'groqApiKey'>): ModelProvider {
  switch (config.modelProvider) {
    case 'gemini':
      return createGeminiProvider({ apiKey: config.geminiApiKey });
    case 'groq':
      return createGroqProvider({ apiKey: config.groqApiKey });
  }
}
