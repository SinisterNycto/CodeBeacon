import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReviewParseError } from '../errors.js';
import type { GenerateRequest, GenerateResponse, ModelProvider } from '../model/provider.js';

export class CacheMissError extends Error {
  override name = 'CacheMissError';
}

function requestKey({ model, system, prompt, schema, temperature, strict }: GenerateRequest): string {
  // `strict` joins the key only when false, so earlier recorded answers keep their keys.
  const keyed = { model, system, prompt, schema: schema ?? null, temperature: temperature ?? null, ...(strict === false ? { strict } : {}) };
  return createHash('sha256').update(JSON.stringify(keyed)).digest('hex');
}

/**
 * Model answers saved to disk by request hash, so a rerun is free, a run cut
 * off by a quota resumes where it stopped, and CI can replay a run with no key.
 *
 * The same request asked twice in one run (the reviewer asks again after an
 * unreadable answer) gets a second entry: `<hash>.1.json`. The prompt is never
 * stored. An answer the provider rejects as unreadable (`ReviewParseError`,
 * e.g. Groq's `json_validate_failed`) is the model's answer too, so it is
 * stored as `{ "unreadable": message }` and thrown again on replay. Other
 * errors (quota, network) are never stored.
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

      if (existsSync(file)) {
        const entry = JSON.parse(readFileSync(file, 'utf8')) as GenerateResponse | { unreadable: string };
        if ('unreadable' in entry) throw new ReviewParseError(entry.unreadable);
        return entry;
      }
      if (mode === 'replay') {
        throw new CacheMissError(`no recorded answer for ${request.model} (${key.slice(0, 16)}.${occurrence})`);
      }
      const save = (entry: object) => writeFileSync(file, JSON.stringify(entry, null, 2) + '\n');
      try {
        const response = await provider.generate(request);
        save(response);
        return response;
      } catch (error) {
        if (error instanceof ReviewParseError) save({ unreadable: error.message });
        throw error;
      }
    },
  };
}
