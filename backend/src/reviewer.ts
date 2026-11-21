import { normalizeFileReview } from './diffLines.js';
import { wrapUntrustedDiff } from './safety.js';
import { isRetryable, ReviewParseError } from './errors.js';
import type { Config } from './config.js';
import { PROMPTS, type PromptId } from './review/prompts.js';
import type { Logger } from './logger.js';
import type { ModelProvider } from './model/provider.js';
import type { FileReview, FileReviewInput, Reviewer } from './types.js';

export const FILE_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          line: { type: 'integer' },
          severity: { type: 'string', enum: ['critical', 'warning', 'suggestion'] },
          message: { type: 'string' },
        },
        required: ['line', 'severity', 'message'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'issues'],
  // OpenAI-style strict structured output (OpenRouter) needs closed objects.
  additionalProperties: false,
};

function filePrompt(input: FileReviewInput): string {
  const parts = [
    `Pull request title: ${input.prTitle}`,
    `File: ${input.filename} (${input.status})`,
    '',
    'Diff (new-file line numbers on the left):',
    input.numberedPatch,
    '',
    input.context === null
      ? 'The full content of this file is not available; review the diff alone.'
      : `File content around the change (head version):\n${input.context}`,
  ];
  if (input.earlier.length) {
    parts.push('', 'Already reported:', ...input.earlier.map((f) => `- line ${f.line}: ${f.message}`));
  }
  return wrapUntrustedDiff(parts.join('\n'));
}

function parseJson(responseText: string): unknown {
  const cleanText = String(responseText || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleanText);
  } catch (error) {
    throw new ReviewParseError(`model output is not valid JSON: ${(error as Error).message}`);
  }
}

/**
 * Worth switching models for: the configured model doesn't exist (any more)
 * for this key (404), or it is overloaded right now (503, "high demand").
 * A 429 is a quota on our key and goes back to the queue instead.
 */
function tryFallback(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  if (status === 404 || status === 503) return true;
  if (isRetryable(error)) return false;
  const msg = String((error as Error)?.message || error).toLowerCase();
  return msg.includes('not found') || msg.includes('not supported') || msg.includes('is not available');
}

/**
 * createReviewer(config, { provider }) -> { reviewFile(input) }: one model call per changed file.
 */
export function createReviewer(
  { reviewModel, reviewFallbackModel, reviewPrompt = 'default' }: Pick<Config, 'reviewModel' | 'reviewFallbackModel'> & { reviewPrompt?: PromptId },
  { logger, provider }: { logger: Logger; provider: ModelProvider },
): Reviewer {
  async function ask<T>(model: string, system: string, prompt: string, schema: object, parse: (text: string) => T): Promise<T> {
    // Temperature 0: the same change should get the same review, and the eval
    // needs repeatable answers to compare models and prompts.
    const once = async () => parse((await provider.generate({ model, system, prompt, schema, temperature: 0 })).text);
    try {
      return await once();
    } catch (error) {
      // Only unreadable output is worth asking again now; a rate limit or
      // outage goes back to the queue, which retries with backoff.
      if (!(error instanceof ReviewParseError)) throw error;
      logger.warn({ err: error, model }, 'model output unreadable; asking once more');
      return once();
    }
  }

  /**
   * Primary model, then the fallback if the primary doesn't exist for this
   * key or is overloaded. Throws on failure: a failed review is an error for the queue to
   * retry or record, never a placeholder that gets posted and saved.
   */
  async function generate<T>(system: string, prompt: string, schema: object, parse: (text: string) => T): Promise<T> {
    try {
      return await ask(reviewModel, system, prompt, schema, parse);
    } catch (primaryError) {
      if (reviewModel === reviewFallbackModel || !tryFallback(primaryError)) throw primaryError;
      logger.warn({ err: primaryError, model: reviewModel, fallback: reviewFallbackModel }, 'primary model unavailable; using fallback');
      return ask(reviewFallbackModel, system, prompt, schema, parse);
    }
  }

  async function reviewFile(input: FileReviewInput): Promise<FileReview> {
    return generate(
      PROMPTS[reviewPrompt].system(input.rules),
      filePrompt(input),
      FILE_REVIEW_SCHEMA,
      (text) => normalizeFileReview(parseJson(text), input.filename),
    );
  }

  return { reviewFile };
}
