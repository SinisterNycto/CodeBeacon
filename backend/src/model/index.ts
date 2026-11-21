import { createGeminiProvider } from './gemini.js';
import { createOpenRouterProvider } from './openrouter.js';
import type { Config } from '../config.js';
import type { ModelProvider } from './provider.js';

/** The provider named by MODEL_PROVIDER. */
export function createModelProvider(
  config: Pick<Config, 'modelProvider' | 'geminiApiKey' | 'openrouterApiKey'>,
): ModelProvider {
  switch (config.modelProvider) {
    case 'gemini':
      return createGeminiProvider({ apiKey: config.geminiApiKey });
    case 'openrouter':
      return createOpenRouterProvider({ apiKey: config.openrouterApiKey });
  }
}
