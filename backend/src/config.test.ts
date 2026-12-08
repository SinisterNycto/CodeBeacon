import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from './config.js';

const fullEnv = {
  DATABASE_URL: 'postgresql://localhost/db',
  GITHUB_APP_ID: '123',
  GITHUB_PRIVATE_KEY: '-----BEGIN KEY-----\\nabc\\n-----END KEY-----',
  GITHUB_WEBHOOK_SECRET: 'secret',
  GEMINI_API_KEY: 'gemini',
  CLERK_SECRET_KEY: 'sk_test_x',
};

test('loadConfig names every missing required variable', () => {
  assert.throws(
    () => loadConfig({}),
    /DATABASE_URL.*GITHUB_APP_ID.*GITHUB_PRIVATE_KEY.*GITHUB_WEBHOOK_SECRET.*GEMINI_API_KEY.*CLERK_SECRET_KEY/s
  );
});

test('loadConfig treats blank values as missing', () => {
  assert.throws(() => loadConfig({ ...fullEnv, CLERK_SECRET_KEY: '  ' }), /CLERK_SECRET_KEY/);
});

test('loadConfig defaults the daily review cap to 50', () => {
  assert.equal(loadConfig(fullEnv).maxReviewsPerInstallationPerDay, 50);
});

test('loadConfig expands escaped newlines in the private key', () => {
  assert.equal(loadConfig(fullEnv).githubPrivateKey, '-----BEGIN KEY-----\nabc\n-----END KEY-----');
});

test('loadConfig splits FRONTEND_ORIGIN into authorized parties', () => {
  const config = loadConfig({ ...fullEnv, FRONTEND_ORIGIN: 'https://a.dev, https://b.dev' });
  assert.deepEqual(config.clerkAuthorizedParties, ['https://a.dev', 'https://b.dev']);
});

test('loadConfig rejects a non-numeric review cap', () => {
  assert.throws(() => loadConfig({ ...fullEnv, MAX_REVIEWS_PER_INSTALLATION_PER_DAY: 'lots' }), /MAX_REVIEWS_PER_INSTALLATION_PER_DAY/);
});

test('loadConfig has queue defaults that let the database sleep', () => {
  const config = loadConfig(fullEnv);
  assert.equal(config.reviewConcurrency, 2);
  assert.equal(config.queuePollIntervalSeconds, 600);
  assert.equal(config.queueRetryLimit, 3);
  assert.equal(config.queueRetryDelaySeconds, 30);
});

test('loadConfig allows a retry limit of zero but not a negative one', () => {
  assert.equal(loadConfig({ ...fullEnv, QUEUE_RETRY_LIMIT: '0' }).queueRetryLimit, 0);
  assert.throws(() => loadConfig({ ...fullEnv, QUEUE_RETRY_LIMIT: '-1' }), /QUEUE_RETRY_LIMIT/);
});

test('loadConfig has review engine defaults', () => {
  const config = loadConfig(fullEnv);
  assert.equal(config.maxFilesPerReview, 25);
  assert.equal(config.reviewFileConcurrency, 4);
  assert.equal(config.botMention, '@codebeacon-by-swastik');
});

test('loadConfig reads review engine overrides and rejects a mention without @', () => {
  const config = loadConfig({ ...fullEnv, MAX_FILES_PER_REVIEW: '10', REVIEW_FILE_CONCURRENCY: '2', BOT_MENTION: '@beacon-bot' });
  assert.equal(config.maxFilesPerReview, 10);
  assert.equal(config.reviewFileConcurrency, 2);
  assert.equal(config.botMention, '@beacon-bot');
  assert.throws(() => loadConfig({ ...fullEnv, BOT_MENTION: 'beacon' }), /BOT_MENTION/);
});

test('loadConfig defaults to gemini and still reads GEMINI_MODEL', () => {
  const config = loadConfig(fullEnv);
  assert.equal(config.modelProvider, 'gemini');
  assert.equal(config.reviewModel, 'gemini-3.8-flash');
  assert.equal(config.reviewFallbackModel, 'gemini-3.5-flash-lite');
  const legacy = loadConfig({ ...fullEnv, GEMINI_MODEL: 'g-1', GEMINI_FALLBACK_MODEL: 'g-0' });
  assert.equal(legacy.reviewModel, 'g-1');
  assert.equal(legacy.reviewFallbackModel, 'g-0');
  const explicit = loadConfig({ ...fullEnv, GEMINI_MODEL: 'g-1', REVIEW_MODEL: 'g-2' });
  assert.equal(explicit.reviewModel, 'g-2');
});

test('loadConfig for groq needs its key, not the gemini key, and defaults to gpt-oss', () => {
  const { GEMINI_API_KEY: _unused, ...withoutGemini } = fullEnv;
  assert.throws(() => loadConfig({ ...withoutGemini, MODEL_PROVIDER: 'groq' }), /GROQ_API_KEY/);
  const config = loadConfig({ ...withoutGemini, MODEL_PROVIDER: 'groq', GROQ_API_KEY: 'gsk' });
  assert.equal(config.modelProvider, 'groq');
  assert.equal(config.groqApiKey, 'gsk');
  assert.equal(config.reviewModel, 'openai/gpt-oss-120b');
  assert.equal(config.reviewFallbackModel, 'openai/gpt-oss-20b');
  const custom = loadConfig({ ...withoutGemini, MODEL_PROVIDER: 'groq', GROQ_API_KEY: 'gsk', REVIEW_MODEL: 'x', REVIEW_FALLBACK_MODEL: 'y', GEMINI_MODEL: 'ignored' });
  assert.deepEqual([custom.reviewModel, custom.reviewFallbackModel], ['x', 'y']);
});

test('loadConfig rejects an unknown model provider', () => {
  assert.throws(() => loadConfig({ ...fullEnv, MODEL_PROVIDER: 'openai' }), /MODEL_PROVIDER/);
});

test('loadConfig reads REVIEW_PROMPT and rejects an unknown one', () => {
  assert.equal(loadConfig(fullEnv).reviewPrompt, 'default');
  assert.equal(loadConfig({ ...fullEnv, REVIEW_PROMPT: 'focused' }).reviewPrompt, 'focused');
  assert.throws(() => loadConfig({ ...fullEnv, REVIEW_PROMPT: 'clever' }), /REVIEW_PROMPT/);
});

test('REVIEW_VERIFY is off by default, can be single, and rejects anything else', () => {
  assert.equal(loadConfig(fullEnv).reviewVerify, 'off');
  assert.equal(loadConfig({ ...fullEnv, REVIEW_VERIFY: 'single' }).reviewVerify, 'single');
  assert.throws(() => loadConfig({ ...fullEnv, REVIEW_VERIFY: 'agent' }), /REVIEW_VERIFY/);
});

test('the context cap per call is small on groq, large on gemini, and can be set', () => {
  const withoutGemini = { ...fullEnv, GEMINI_API_KEY: '' };
  assert.equal(loadConfig(fullEnv).reviewContextChars, 60_000);
  assert.equal(loadConfig({ ...withoutGemini, MODEL_PROVIDER: 'groq', GROQ_API_KEY: 'gsk' }).reviewContextChars, 16_000);
  assert.equal(loadConfig({ ...fullEnv, REVIEW_CONTEXT_CHARS: '9000' }).reviewContextChars, 9000);
  // Gemini first with a Groq fallback: the request must also fit Groq.
  assert.equal(loadConfig({ ...fullEnv, GROQ_API_KEY: 'gsk' }).reviewContextChars, 16_000);
});

test('with both keys set, the fallback is the other provider', () => {
  const both = { ...fullEnv, GROQ_API_KEY: 'gsk' };
  const groqFirst = loadConfig({ ...both, MODEL_PROVIDER: 'groq' });
  assert.equal(groqFirst.reviewFallbackProvider, 'gemini');
  assert.deepEqual([groqFirst.reviewModel, groqFirst.reviewFallbackModel], ['openai/gpt-oss-120b', 'gemini-3.5-flash-lite']);
  const geminiFirst = loadConfig(both);
  assert.equal(geminiFirst.reviewFallbackProvider, 'groq');
  assert.deepEqual([geminiFirst.reviewModel, geminiFirst.reviewFallbackModel], ['gemini-3.8-flash', 'openai/gpt-oss-120b']);
});

test('with one key, the fallback stays on the same provider', () => {
  assert.equal(loadConfig(fullEnv).reviewFallbackProvider, 'gemini');
  assert.equal(loadConfig(fullEnv).reviewFallbackModel, 'gemini-3.5-flash-lite');
});

test('REVIEW_FALLBACK_PROVIDER overrides the default and needs its key', () => {
  const both = { ...fullEnv, GROQ_API_KEY: 'gsk', MODEL_PROVIDER: 'groq' };
  const same = loadConfig({ ...both, REVIEW_FALLBACK_PROVIDER: 'groq' });
  assert.deepEqual([same.reviewFallbackProvider, same.reviewFallbackModel], ['groq', 'openai/gpt-oss-20b']);
  assert.throws(() => loadConfig({ ...fullEnv, REVIEW_FALLBACK_PROVIDER: 'groq' }), /GROQ_API_KEY/);
  assert.throws(() => loadConfig({ ...fullEnv, REVIEW_FALLBACK_PROVIDER: 'openai' }), /REVIEW_FALLBACK_PROVIDER/);
});
