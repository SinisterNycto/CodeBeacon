import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GenerateRequest, GenerateResponse, ModelProvider } from '../model/provider.js';

export class CacheMissError extends Error {
  override name = 'CacheMissError';
}

function requestKey({ model, system, prompt, schema, temperature }: GenerateRequest): string {
  return createHash('sha256')
    .update(JSON.stringify({ model, system, prompt, schema: schema ?? null, temperature: temperature ?? null }))
    .digest('hex');
}

/**
 * Model answers saved to disk by request hash, so a rerun is free, a run cut
 * off by a quota resumes where it stopped, and CI can replay a run with no key.
 *
 * The same request asked twice in one run (the reviewer asks again after an
 * unreadable answer) gets a second entry: `<hash>.1.json`. Only answers are
 * stored, never the prompt; errors are never stored.
 */
export function withCache(provider: ModelProvider, { dir, mode }: { dir: string; mode: 'record' | 'replay' }): ModelProvider {
  const seen = new Map<string, number>();
  mkdirSync(dir, { recursive: true });

  return {
    async generate(request) {
      const key = requestKey(request);
      const occurrence = seen.get(key) ?? 0;
      seen.set(key, occurrence + 1);
      const file = join(dir, `${key.slice(0, 16)}.${occurrence}.json`);

      if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as GenerateResponse;
      if (mode === 'replay') {
        throw new CacheMissError(`no recorded answer for ${request.model} (${key.slice(0, 16)}.${occurrence})`);
      }
      const response = await provider.generate(request);
      writeFileSync(file, JSON.stringify(response, null, 2) + '\n');
      return response;
    },
  };
}
