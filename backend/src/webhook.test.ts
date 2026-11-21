import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from './app.js';
import { createWebhookHandler, createReviewProcessor } from './webhook.js';
import { createFakeStore } from './testing/fakeStore.js';
import { request } from './testing/http.js';
import type { ReviewJob } from './webhook.js';
import type { FakeStore } from './testing/fakeStore.js';
import type { ReviewResult } from './types.js';
import { silentLogger } from './testing/logger.js';

const SECRET = 'webhook-secret';
const DAY = 24 * 60 * 60 * 1000;
const config = { githubWebhookSecret: SECRET, maxReviewsPerInstallationPerDay: 2 };

function sign(raw: string) {
  return `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;
}

function prPayload(overrides = {}) {
  return {
    action: 'opened',
    installation: { id: 10 },
    repository: { name: 'api', owner: { login: 'acme' } },
    pull_request: { number: 7, title: 'Add thing', user: { login: 'octocat', id: 1 }, head: { sha: 'abc' } },
    ...overrides,
  };
}

function handlerApp(processReview: (job: ReviewJob) => Promise<unknown>) {
  return createApp({
    logger: silentLogger,
    store: createFakeStore(),
    webhookHandler: createWebhookHandler({ config, processReview: async (job) => { await processReview(job); } }),
  });
}

function signedRequest(
  payload: unknown,
  { event = 'pull_request', contentType = 'application/json', signature }: { event?: string; contentType?: string; signature?: string } = {},
) {
  const raw = JSON.stringify(payload);
  return {
    rawBody: raw,
    headers: {
      'content-type': contentType,
      'x-github-event': event,
      'x-hub-signature-256': signature ?? sign(raw),
    },
  };
}

test('form-encoded webhook -> 415', async () => {
  const res = await request(handlerApp(async () => {}), 'POST', '/api/webhook', {
    rawBody: 'payload=%7B%7D',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-github-event': 'ping' },
  });
  assert.equal(res.status, 415);
});

test('bad signature -> 401 and nothing is processed', async () => {
  const jobs: ReviewJob[] = [];
  const res = await request(handlerApp(async (job: ReviewJob) => jobs.push(job)), 'POST', '/api/webhook',
    signedRequest(prPayload(), { signature: 'sha256=deadbeef' }));
  assert.equal(res.status, 401);
  assert.equal(jobs.length, 0);
});

test('signed pull_request opened -> 200 and a job with the author id', async () => {
  const jobs: ReviewJob[] = [];
  const res = await request(handlerApp(async (job: ReviewJob) => jobs.push(job)), 'POST', '/api/webhook', signedRequest(prPayload()));
  assert.equal(res.status, 200);
  assert.deepEqual(jobs, [{
    installationId: 10, owner: 'acme', repoName: 'api', prNumber: 7, prTitle: 'Add thing',
    prAuthor: 'octocat', prAuthorId: 1, commitSha: 'abc',
  }]);
});

test('other events and actions are acknowledged and ignored', async () => {
  const jobs: ReviewJob[] = [];
  const app = handlerApp(async (job: ReviewJob) => jobs.push(job));
  assert.equal((await request(app, 'POST', '/api/webhook', signedRequest({ zen: 'hi' }, { event: 'ping' }))).status, 200);
  assert.equal((await request(app, 'POST', '/api/webhook', signedRequest(prPayload({ action: 'closed' })))).status, 200);
  assert.equal(jobs.length, 0);
});

test('pull_request without an installation -> 400', async () => {
  const res = await request(handlerApp(async () => {}), 'POST', '/api/webhook',
    signedRequest(prPayload({ installation: undefined })));
  assert.equal(res.status, 400);
});

// --- review processor ---

const job = {
  installationId: 10, owner: 'acme', repoName: 'api', prNumber: 7, prTitle: 'Add thing',
  prAuthor: 'old-name', prAuthorId: 1, commitSha: 'abc',
};

function processorDeps({ store = createFakeStore(), review }: { store?: FakeStore; review?: ReviewResult } = {}) {
  const calls = { octokit: 0, posted: [] as unknown[][], emails: [] as Array<{ subject: string; to: string | null | undefined; html: string }> };
  const github = {
    async getOctokit() { calls.octokit += 1; return { request: async () => ({ data: {} }) }; },
    async getPRFiles() { return { text: 'File: a.js\n+x', lineMap: new Map() }; },
    async postReviewComments(...args: unknown[]) { calls.posted.push(args); },
  };
  const reviewer = {
    async reviewPRDiff() {
      return review ?? { summary: 'Looks risky.', verdict: 'COMMENT', issues: [{ file: 'a.js', line: 1, severity: 'critical', message: 'boom' }] };
    },
  };
  const mailer = { async sendAlertEmail(subject: string, text: string, html: string, to: string | null | undefined) { calls.emails.push({ subject, to, html }); } };
  return { calls, store, deps: { config, store, github, reviewer, mailer, logger: silentLogger, now: () => Date.now() } };
}

test('installation at its daily cap posts nothing to github', async () => {
  const store = createFakeStore({
    reviews: [
      { repoName: 'acme/x', prNumber: 1, commitSha: 'a', installationId: 10, createdAt: new Date() },
      { repoName: 'acme/x', prNumber: 2, commitSha: 'b', installationId: 10, createdAt: new Date() },
    ],
  });
  const { calls, deps } = processorDeps({ store });
  await createReviewProcessor(deps)(job);
  assert.equal(calls.octokit, 0);
  assert.equal(calls.posted.length, 0);
});

test('reviews older than a day do not count toward the cap', async () => {
  const store = createFakeStore({
    reviews: [
      { repoName: 'acme/x', prNumber: 1, commitSha: 'a', installationId: 10, createdAt: new Date(Date.now() - 2 * DAY) },
      { repoName: 'acme/x', prNumber: 2, commitSha: 'b', installationId: 10, createdAt: new Date(Date.now() - 2 * DAY) },
    ],
  });
  const { calls, deps } = processorDeps({ store });
  await createReviewProcessor(deps)(job);
  assert.equal(calls.posted.length, 1);
});

test('a review saves the installation and author ids', async () => {
  const { store, deps } = processorDeps();
  await createReviewProcessor(deps)(job);
  const saved = store.state.reviews[0];
  assert.equal(saved.repoName, 'acme/api');
  assert.equal(saved.installationId, 10);
  assert.equal(saved.prAuthorId, 1);
  assert.equal(saved.issueCount, 1);
});

test('an already reviewed commit is skipped', async () => {
  const store = createFakeStore({ reviews: [{ repoName: 'acme/api', prNumber: 7, commitSha: 'abc', installationId: 10 }] });
  const { calls, deps } = processorDeps({ store });
  await createReviewProcessor(deps)(job);
  assert.equal(calls.posted.length, 0);
});

test('alerts go to the user matched by prAuthorId even after a login rename', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'new-name', alertEmail: 'me@example.com' }],
  });
  const { calls, deps } = processorDeps({ store });
  await createReviewProcessor(deps)(job);
  assert.deepEqual(calls.emails.map((e) => e.to), ['me@example.com']);
});

test('no linked user -> no email sent', async () => {
  const store = createFakeStore({
    users: [{ id: 'u2', clerkId: 'c2', githubId: 999, githubLogin: 'old-name', alertEmail: 'other@example.com' }],
  });
  const { calls, deps } = processorDeps({ store });
  await createReviewProcessor(deps)(job);
  assert.equal(calls.emails.length, 0);
});

test('a review with no critical issues sends no email', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'x', alertEmail: 'me@example.com' }],
  });
  const { calls, deps } = processorDeps({ store, review: { summary: 'Fine.', verdict: 'COMMENT', issues: [] } });
  await createReviewProcessor(deps)(job);
  assert.equal(calls.emails.length, 0);
});

test('alert emails escape model output', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'x', alertEmail: 'me@example.com' }],
  });
  const { calls, deps } = processorDeps({
    store,
    review: { summary: '<img src=x onerror=alert(1)>', verdict: 'REQUEST_CHANGES', issues: [] },
  });
  await createReviewProcessor(deps)(job);
  assert.ok(!calls.emails[0].html.includes('<img'));
  assert.ok(!/debug/i.test(calls.emails[0].html));
});
