import type { TokenUsage } from './provider.js';

interface Price {
  /** First UTC day the price applies; unset for the earliest one. */
  from?: string;
  /** USD per million tokens. */
  input: number;
  output: number;
}

// List prices, read from the vendors' pages on 2026-12-07, oldest first. A
// model's price change is a new entry, so past calls keep the old one.
const PRICES: Record<string, Price[]> = {
  'openai/gpt-oss-120b': [{ input: 0.33, output: 0.71 }],
  'openai/gpt-oss-20b': [{ input: 0.17, output: 0.36 }],
  'gemini-3.8-flash': [{ input: 0.75, output: 3.75 }, { from: '2027-01-01', input: 1.5, output: 7.5 }],
  'gemini-3.5-flash-lite': [{ input: 0.3, output: 2.5 }],
  // Served by gemini-3.5-flash-lite since 2026-12-01.
  'gemini-2.5-flash': [{ input: 0.3, output: 2.5 }],
};

/**
 * What a call would cost at list price: an estimate, not a bill. Null, never
 * zero, when the model or the token counts are unknown.
 */
export function costUsd(model: string, usage: TokenUsage | null, at: Date): number | null {
  if (!usage || !Object.hasOwn(PRICES, model)) return null;
  const price = PRICES[model].filter((p) => !p.from || at >= new Date(p.from)).at(-1);
  if (!price) return null;
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}
