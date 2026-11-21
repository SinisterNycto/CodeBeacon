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
