/**
 * npm run eval -- --model <id>[,<id>] [--prompt default|focused|checklist|all]
 *                 [--provider groq|gemini] [--cases <id>,<id>] [--limit n]
 *                 [--rpm n] [--replay] [--control] [--verify tools|no-tools]
 * npm run eval -- --smoke [--update]   replay the CI smoke set (no key, no network)
 * npm run eval -- --readme             rewrite the README table from eval/results
 *
 * Keys come from backend/.env (GROQ_API_KEY or GEMINI_API_KEY). Groq's free
 * tier allows 8K tokens a minute on gpt-oss, so calls are spaced (--rpm, default
 * 4) and a rate limit waits for the Retry-After Groq sends.
 *
 * --control also reviews each case's original fix as a PR. A finding on the
 * lines the fix wrote is a false alarm, and "net recall" counts cases where
 * the bug was caught and the fix left alone. It doubles the calls.
 *
 * --verify sends every finding to the verifier before scoring it. With "tools"
 * it reads the repository in eval/repos (npm run eval:repos first).
 */
import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createLogger } from '../logger.js';
import { createModelProvider } from '../model/index.js';
import { MODEL_PROVIDERS, contextMaxCharsFor, type ModelProviderName } from '../config.js';
import { isPromptId, PROMPT_IDS, type PromptId } from '../review/prompts.js';
import type { ModelProvider } from '../model/provider.js';
import { loadCases, type EvalCase } from './cases.js';
import { dirSnapshot } from './repos.js';
import { memorySnapshot } from '../review/tools.js';
import { CacheMissError, withCache } from './cache.js';
import { withThrottle } from './throttle.js';
import { runEval, type RunResult, type VerifyOptions } from './run.js';
import { compareRuns, markdownTable, readResults, replaceBetweenMarkers, writeResult } from './report.js';

const EVAL_DIR = fileURLToPath(new URL('../../eval/', import.meta.url));
const README = fileURLToPath(new URL('../../../README.md', import.meta.url));
const CASES_DIR = join(EVAL_DIR, 'cases');
const CACHE_DIR = join(EVAL_DIR, 'cache');
const RESULTS_DIR = join(EVAL_DIR, 'results');
const REPOS_DIR = join(EVAL_DIR, 'repos');
const SMOKE_FILE = join(EVAL_DIR, 'smoke.json');
const SMOKE_BASELINE = join(RESULTS_DIR, 'smoke.json');

const { values } = parseArgs({
  options: {
    provider: { type: 'string' },
    model: { type: 'string' },
    prompt: { type: 'string', default: 'default' },
    cases: { type: 'string' },
    limit: { type: 'string' },
    rpm: { type: 'string', default: '4' },
    replay: { type: 'boolean', default: false },
    control: { type: 'boolean', default: false },
    verify: { type: 'string' },
    smoke: { type: 'boolean', default: false },
    update: { type: 'boolean', default: false },
    readme: { type: 'boolean', default: false },
  },
});

const logger = createLogger({ level: process.env.LOG_LEVEL || 'warn' });

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function list(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

function prompts(raw: string): PromptId[] {
  if (raw === 'all') return [...PROMPT_IDS];
  const ids = list(raw);
  for (const id of ids) if (!isPromptId(id)) fail(`unknown prompt "${id}"; use ${PROMPT_IDS.join(', ')} or all`);
  return ids as PromptId[];
}

function providerName(): ModelProviderName {
  const name = (values.provider ?? process.env.MODEL_PROVIDER ?? 'groq') as ModelProviderName;
  if (!MODEL_PROVIDERS.includes(name)) fail(`unknown provider "${name}"`);
  return name;
}

function liveProvider(): ModelProvider {
  const name = providerName();
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const groqApiKey = process.env.GROQ_API_KEY?.trim() ?? '';
  if (name === 'gemini' && !geminiApiKey) fail('set GEMINI_API_KEY in backend/.env');
  if (name === 'groq' && !groqApiKey) fail('set GROQ_API_KEY in backend/.env');
  const rpm = Number(values.rpm);
  if (!(rpm > 0)) fail('--rpm must be a positive number');
  return withThrottle(createModelProvider({ modelProvider: name, geminiApiKey, groqApiKey }), { rpm, retries: 6 });
}

const offline: ModelProvider = {
  async generate() {
    throw new Error('replay mode never calls a model');
  },
};

function printCase(result: RunResult['cases'][number], index: number, total: number) {
  const hits = result.findings.filter((f) => f.hit).length;
  const mark = result.error ? '!' : hits ? '✓' : '✗';
  const detail = result.error ? result.error : `${hits}/${result.findings.length} findings on the bug`;
  const unreadable = result.failedFiles.length ? `, ${result.failedFiles.length} unreadable` : '';
  const control = result.control
    ? result.control.error
      ? `; clean fix: ${result.control.error}`
      : `; clean fix ${result.control.findings.some((f) => f.hit) ? 'flagged' : 'left alone'}`
    : '';
  console.log(`[${index + 1}/${total}] ${mark} ${result.id}  ${detail}${unreadable}${control}`);
}

function verifyOptions(cases: EvalCase[]): VerifyOptions | undefined {
  const mode = values.verify;
  if (mode === undefined) return undefined;
  if (mode !== 'tools' && mode !== 'no-tools') fail('--verify is "tools" or "no-tools"');
  if (mode === 'no-tools') return { mode, snapshotFor: () => memorySnapshot({}) };
  const missing = cases.filter((c) => !existsSync(join(REPOS_DIR, c.id)));
  if (missing.length) fail(`no repository for ${missing.length} cases (${missing[0].id}, ...); run npm run eval:repos`);
  return { mode, snapshotFor: (c) => dirSnapshot(join(REPOS_DIR, c.id)) };
}

async function evaluate(model: string, prompt: PromptId, caseIds: string[] | undefined, replay: boolean, control: boolean): Promise<RunResult> {
  let cases = loadCases(CASES_DIR, { ids: caseIds });
  if (values.limit) cases = cases.slice(0, Number(values.limit));
  const verify = verifyOptions(cases);
  const provider = withCache(replay ? offline : liveProvider(), { dir: CACHE_DIR, mode: replay ? 'replay' : 'record' });
  console.log(`\n${model} / ${prompt}: ${cases.length} cases${control ? ' with the clean-fix control' : ''}${replay ? ' (replay)' : ''}`);
  try {
    return await runEval({
      cases, provider, model, prompt, logger, control, verify,
      // The production cap for the provider, so the eval sends what a real review would.
      contextMaxChars: contextMaxCharsFor(providerName()),
      onCase: (r, i) => printCase(r, i, cases.length),
    });
  } catch (error) {
    if (error instanceof CacheMissError) {
      fail(`${error.message}\nThe prompt or the engine changed since this was recorded. Re-record with a live run:\n  npm run eval -- --model ${model} --prompt ${prompt}${values.verify ? ` --verify ${values.verify}` : ''}${caseIds ? ` --cases ${caseIds.join(',')}` : ''}`);
    }
    throw error;
  }
}

async function smoke() {
  if (!existsSync(SMOKE_FILE)) fail('eval/smoke.json is missing');
  const spec = JSON.parse(readFileSync(SMOKE_FILE, 'utf8')) as { provider: ModelProviderName; model: string; prompt: PromptId; control: boolean; cases: string[] };
  values.provider = spec.provider;
  const result = await evaluate(spec.model, spec.prompt, spec.cases, true, spec.control);
  if (values.update) {
    writeFileSync(SMOKE_BASELINE, JSON.stringify(result, null, 2) + '\n');
    console.log('wrote eval/results/smoke.json');
    return;
  }
  if (!existsSync(SMOKE_BASELINE)) fail('eval/results/smoke.json is missing; run npm run eval -- --smoke --update');
  const problems = compareRuns(JSON.parse(readFileSync(SMOKE_BASELINE, 'utf8')) as RunResult, result);
  if (problems.length) {
    fail(`smoke eval differs from eval/results/smoke.json:\n${problems.map((p) => `  ${p}`).join('\n')}\nIf the change is intended, run npm run eval -- --smoke --update and commit the result.`);
  }
  console.log(`smoke eval matches the baseline (${result.summary.all.caught}/${result.summary.cases} caught)`);
}

function readme() {
  const table = markdownTable(readResults(RESULTS_DIR));
  writeFileSync(README, replaceBetweenMarkers(readFileSync(README, 'utf8'), table));
  console.log(table);
}

async function main() {
  if (values.smoke) return smoke();
  if (values.readme) return readme();
  const models = [...new Set(list(values.model))];
  if (!models.length) fail('pass --model <id>[,<id>] (or --smoke, or --readme)');
  const caseIds = values.cases ? list(values.cases) : undefined;

  const results: RunResult[] = [];
  for (const model of models) {
    for (const prompt of prompts(values.prompt)) {
      const result = await evaluate(model, prompt, caseIds, values.replay, values.control);
      results.push(result);
      // Partial runs (a quota, --cases, --limit) are shown but don't replace a full result.
      const full = result.complete && !caseIds && !values.limit;
      if (full) console.log(`saved ${writeResult(RESULTS_DIR, result)}`);
      const missed = result.cases.filter((c) => !c.error && !c.findings.some((f) => f.hit)).map((c) => c.id);
      if (missed.length) console.log(`missed: ${missed.join(', ')}`);
      if (!result.complete) {
        console.log('stopped early: the provider quota is used up. Answers so far are cached; run the same command later to continue.');
        console.log(`\n${markdownTable(results)}`);
        process.exitCode = 2;
        return;
      }
    }
  }
  console.log(`\n${markdownTable(results)}`);
}

await main();
