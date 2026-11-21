import { isPromptId, PROMPT_IDS, type PromptId } from './review/prompts.js';

export const MODEL_PROVIDERS = ['gemini', 'openrouter'] as const;
export type ModelProviderName = (typeof MODEL_PROVIDERS)[number];

/** Required for every provider; the provider adds its own key (and, for OpenRouter, a model). */
function requiredFor(provider: ModelProviderName): string[] {
  const providerVars = provider === 'gemini' ? ['GEMINI_API_KEY'] : ['OPENROUTER_API_KEY', 'REVIEW_MODEL'];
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

function modelProvider(env: Env): ModelProviderName {
  const raw = value(env, 'MODEL_PROVIDER') || 'gemini';
  if (!(MODEL_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`MODEL_PROVIDER must be one of ${MODEL_PROVIDERS.join(', ')}, got "${raw}"`);
  }
  return raw as ModelProviderName;
}

/**
 * Gemini keeps its old variable names and defaults. OpenRouter has no default
 * model: free models are retired too often for one to be safe to hard-code.
 */
function models(env: Env, provider: ModelProviderName) {
  if (provider === 'gemini') {
    return {
      reviewModel: value(env, 'REVIEW_MODEL') || value(env, 'GEMINI_MODEL') || 'gemini-3.8-flash',
      reviewFallbackModel: value(env, 'REVIEW_FALLBACK_MODEL') || value(env, 'GEMINI_FALLBACK_MODEL') || 'gemini-2.5-flash',
    };
  }
  const reviewModel = value(env, 'REVIEW_MODEL');
  return { reviewModel, reviewFallbackModel: value(env, 'REVIEW_FALLBACK_MODEL') || reviewModel };
}

function prompt(env: Env): PromptId {
  const raw = value(env, 'REVIEW_PROMPT') || 'default';
  if (!isPromptId(raw)) throw new Error(`REVIEW_PROMPT must be one of ${PROMPT_IDS.join(', ')}, got "${raw}"`);
  return raw;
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
  const provider = modelProvider(env);
  const missing = requiredFor(provider).filter((name) => !value(env, name));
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
    openrouterApiKey: value(env, 'OPENROUTER_API_KEY'),
    ...models(env, provider),
    reviewPrompt: prompt(env),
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
    botMention: mention(env, 'BOT_MENTION', '@codebeacon'),
  });
}

export type Config = ReturnType<typeof loadConfig>;
