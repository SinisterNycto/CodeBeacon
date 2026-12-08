import { isPromptId, PROMPT_IDS, type PromptId } from './review/prompts.js';

export const MODEL_PROVIDERS = ['gemini', 'groq'] as const;
export type ModelProviderName = (typeof MODEL_PROVIDERS)[number];

/** Required for every provider; the provider adds its own key. */
const KEY_FOR: Record<ModelProviderName, string> = { gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY' };

function requiredFor(provider: ModelProviderName, fallback: ModelProviderName): string[] {
  const providerVars = [...new Set([KEY_FOR[provider], KEY_FOR[fallback]])];
  return ['DATABASE_URL', 'GITHUB_APP_ID', 'GITHUB_PRIVATE_KEY', 'GITHUB_WEBHOOK_SECRET', ...providerVars, 'CLERK_SECRET_KEY'];
}

type Env = Record<string, string | undefined>;

function value(env: Env, name: string): string {
  const raw = env[name];
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = value(env, name);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return parsed;
}

function nonNegativeInt(env: Env, name: string, fallback: number): number {
  const raw = value(env, name);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return parsed;
}

function mention(env: Env, name: string, fallback: string): string {
  const raw = value(env, name) || fallback;
  if (!/^@[A-Za-z0-9][A-Za-z0-9-]*$/.test(raw)) {
    throw new Error(`${name} must look like @name, got "${raw}"`);
  }
  return raw;
}

function providerName(env: Env, name: string, fallback: string): ModelProviderName {
  const raw = value(env, name) || fallback;
  if (!(MODEL_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of ${MODEL_PROVIDERS.join(', ')}, got "${raw}"`);
  }
  return raw as ModelProviderName;
}

/**
 * Where a review goes when the primary model is out of quota, overloaded or
 * missing: REVIEW_FALLBACK_PROVIDER if set, else the other provider when its
 * key is there (its own quota, so it still answers), else the same provider.
 */
function fallbackProvider(env: Env, primary: ModelProviderName): ModelProviderName {
  const other: ModelProviderName = primary === 'gemini' ? 'groq' : 'gemini';
  return providerName(env, 'REVIEW_FALLBACK_PROVIDER', value(env, KEY_FOR[other]) ? other : primary);
}

/**
 * Gemini keeps its old variable names and defaults. On the same provider the
 * fallback is a smaller model with its own rate limit (gemini-3.5-flash-lite,
 * gpt-oss-20b). On the other provider it is gemini-3.5-flash-lite or gpt-oss-120b.
 */
function models(env: Env, provider: ModelProviderName, fallback: ModelProviderName) {
  const geminiFallback = value(env, 'GEMINI_FALLBACK_MODEL') || 'gemini-3.5-flash-lite';
  const model = provider === 'gemini' ? value(env, 'GEMINI_MODEL') || 'gemini-3.8-flash' : 'openai/gpt-oss-120b';
  const fallbackModel = fallback === 'gemini'
    ? geminiFallback
    : provider === 'groq' ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b';
  return {
    reviewModel: value(env, 'REVIEW_MODEL') || model,
    reviewFallbackProvider: fallback,
    reviewFallbackModel: value(env, 'REVIEW_FALLBACK_MODEL') || fallbackModel,
  };
}

export const VERIFY_MODES = ['off', 'single'] as const;
export type VerifyMode = (typeof VERIFY_MODES)[number];

/** A second model call per finding that drops what it can't confirm (see docs/design.md). */
function verifyMode(env: Env): VerifyMode {
  const raw = value(env, 'REVIEW_VERIFY') || 'off';
  if (!(VERIFY_MODES as readonly string[]).includes(raw)) throw new Error(`REVIEW_VERIFY must be one of ${VERIFY_MODES.join(', ')}, got "${raw}"`);
  return raw as VerifyMode;
}

function prompt(env: Env): PromptId {
  const raw = value(env, 'REVIEW_PROMPT') || 'default';
  if (!isPromptId(raw)) throw new Error(`REVIEW_PROMPT must be one of ${PROMPT_IDS.join(', ')}, got "${raw}"`);
  return raw;
}

/**
 * Characters of file context per model call. Groq's free tier allows 8K
 * tokens a minute and rejects a bigger single request outright (413), so its
 * cap keeps one call near 4K context tokens; Gemini takes far more.
 */
export function contextMaxCharsFor(provider: ModelProviderName): number {
  return provider === 'groq' ? 16_000 : 60_000;
}

function list(env: Env, name: string): string[] {
  return value(env, name)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Read and validate configuration once at startup, so a missing secret stops
 * the process with a clear message instead of failing on the first request.
 */
export function loadConfig(env: Env = process.env) {
  const provider = providerName(env, 'MODEL_PROVIDER', 'gemini');
  const fallback = fallbackProvider(env, provider);
  const missing = requiredFor(provider, fallback).filter((name) => !value(env, name));
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  return Object.freeze({
    port: positiveInt(env, 'PORT', 3001),
    databaseUrl: value(env, 'DATABASE_URL'),
    githubAppId: value(env, 'GITHUB_APP_ID'),
    githubPrivateKey: value(env, 'GITHUB_PRIVATE_KEY').replace(/\\n/g, '\n'),
    githubWebhookSecret: value(env, 'GITHUB_WEBHOOK_SECRET'),
    modelProvider: provider,
    geminiApiKey: value(env, 'GEMINI_API_KEY'),
    groqApiKey: value(env, 'GROQ_API_KEY'),
    ...models(env, provider, fallback),
    reviewPrompt: prompt(env),
    reviewVerify: verifyMode(env),
    // The smaller cap of the two, so a request can go to either provider.
    reviewContextChars: positiveInt(env, 'REVIEW_CONTEXT_CHARS', Math.min(contextMaxCharsFor(provider), contextMaxCharsFor(fallback))),
    clerkSecretKey: value(env, 'CLERK_SECRET_KEY'),
    clerkAuthorizedParties: list(env, 'FRONTEND_ORIGIN'),
    resendApiKey: value(env, 'RESEND_API_KEY') || null,
    alertFromEmail: value(env, 'ALERT_FROM_EMAIL') || 'CodeBeacon Alerts <onboarding@resend.dev>',
    maxReviewsPerInstallationPerDay: positiveInt(env, 'MAX_REVIEWS_PER_INSTALLATION_PER_DAY', 50),
    repoAccessTtlMs: positiveInt(env, 'REPO_ACCESS_TTL_MS', 10 * 60 * 1000),
    logLevel: value(env, 'LOG_LEVEL') || 'info',
    reviewConcurrency: positiveInt(env, 'REVIEW_CONCURRENCY', 2),
    // The worker is woken in process after every enqueue and retry delay, so
    // polling is only a backstop. A slow poll lets a serverless database
    // (Neon) scale to zero between reviews.
    queuePollIntervalSeconds: positiveInt(env, 'QUEUE_POLL_INTERVAL_SECONDS', 600),
    queueRetryLimit: nonNegativeInt(env, 'QUEUE_RETRY_LIMIT', 3),
    queueRetryDelaySeconds: positiveInt(env, 'QUEUE_RETRY_DELAY_SECONDS', 30),
    // One model call per file: these bound the cost and the burst per review.
    maxFilesPerReview: positiveInt(env, 'MAX_FILES_PER_REVIEW', 25),
    reviewFileConcurrency: positiveInt(env, 'REVIEW_FILE_CONCURRENCY', 4),
    // "<mention> review" in a PR comment asks for a full review.
    botMention: mention(env, 'BOT_MENTION', '@codebeacon-by-swastik'),
  });
}

export type Config = ReturnType<typeof loadConfig>;
