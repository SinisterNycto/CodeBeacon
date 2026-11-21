import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewWorker, type ReviewJobData } from './worker.js';
import { createFakeStore, type FakeStore } from '../testing/fakeStore.js';
import { createTestLogger, silentLogger } from '../testing/logger.js';
import { ReviewParseError } from '../errors.js';
import type { ReviewResult } from '../types.js';
import type { Job } from 'pg-boss';

const config = { queueRetryLimit: 3, queueRetryDelaySeconds: 30 };
const okReview: ReviewResult = {
  summary: 'Looks risky.',
  verdict: 'COMMENT',
  issues: [{ file: 'a.js', line: 1, severity: 'critical', message: 'boom' }],
};
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

function job(runId: string, retryCount = 0): Job<ReviewJobData> {
  return { id: `job-${runId}`, name: 'review', data: { runId }, retryCount } as Job<ReviewJobData>;
}

async function setup({ store = createFakeStore(), diff = 'File: a.js\n+x', reviews = [okReview as ReviewResult | Error] } = {}) {
  const calls = { posted: 0, model: 0, emails: [] as string[], wakes: [] as number[] };
  const queue = { wakeAfter: (ms: number) => { calls.wakes.push(ms); } };
  const github = {
    async getOctokit() { return { request: async () => ({ data: {} }) }; },
    async getPRFiles() { return { text: diff, lineMap: new Map() }; },
    async postReviewComments() { calls.posted += 1; },
  };
  const reviewer = {
    async reviewPRDiff() {
      const next = reviews[Math.min(calls.model, reviews.length - 1)];
      calls.model += 1;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const mailer = { async sendAlertEmail(subject: string, text: string, html: string, to: string | null | undefined) { if (to) calls.emails.push(to); } };
  const { logger, lines } = createTestLogger();
  const worker = createReviewWorker({ store, github, reviewer, mailer, queue, config, logger });
  const { run } = await store.admitRun({
    deliveryId: 'delivery-1', installationId: 10, repoName: 'acme/api', prNumber: 7, prTitle: 't',
    prAuthor: 'octocat', prAuthorId: 1, commitSha: 'abc',
  }, { dailyLimit: 50, since: new Date(0) }, async () => {});
  return { store, worker, calls, runId: run.id, lines };
}

test('success posts once, saves the review and marks the run done', async () => {
  const { store, worker, calls, runId } = await setup();
  await worker([job(runId)]);
  assert.equal(calls.posted, 1);
  const run = (store as FakeStore).state.runs[0];
  assert.equal(run.status, 'done');
  assert.equal(run.attempts, 1);
  assert.equal(store.state.reviews.length, 1);
  assert.equal(run.reviewId, store.state.reviews[0].id);
});

test('job logs carry the run and delivery ids', async () => {
  const { worker, runId, lines } = await setup();
  await worker([job(runId)]);
  const done = lines.find((line) => line.msg === 'review done');
  assert.equal(done?.runId, runId);
  assert.equal(done?.deliveryId, 'delivery-1');
  assert.equal(done?.repo, 'acme/api');
});

test('a 429 then success: requeued with a wake-up, then done with attempts 2 and one post', async () => {
  const { store, worker, calls, runId } = await setup({ reviews: [httpError(429), okReview] });
  await assert.rejects(worker([job(runId, 0)]), /429/);
  assert.equal(store.state.runs[0].status, 'queued');
  assert.equal(store.state.runs[0].error, 'HTTP 429');
  assert.deepEqual(calls.wakes, [30 * 2 * 1000 + 1000]);
  assert.equal(calls.posted, 0);

  await worker([job(runId, 1)]);
  assert.equal(store.state.runs[0].status, 'done');
  assert.equal(store.state.runs[0].attempts, 2);
  assert.equal(calls.posted, 1);
});

test('the wake-up delay grows with each retry', async () => {
  const { worker, calls, runId } = await setup({ reviews: [httpError(503)] });
  await assert.rejects(worker([job(runId, 2)]));
  assert.deepEqual(calls.wakes, [30 * 8 * 1000 + 1000]);
});

test('unreadable model output fails the run: nothing posted, no review', async () => {
  const { store, worker, calls, runId } = await setup({ reviews: [new ReviewParseError('not json')] });
  await worker([job(runId)]);
  assert.equal(store.state.runs[0].status, 'failed');
  assert.match(store.state.runs[0].error ?? '', /not json/);
  assert.equal(calls.posted, 0);
  assert.equal(store.state.reviews.length, 0);
  assert.equal(calls.wakes.length, 0);
});

test('a retryable error on the last retry fails the run instead of throwing', async () => {
  const { store, worker, calls, runId } = await setup({ reviews: [httpError(503)] });
  await worker([job(runId, 3)]);
  assert.equal(store.state.runs[0].status, 'failed');
  assert.equal(calls.wakes.length, 0);
  assert.equal(store.state.reviews.length, 0);
});

test('an empty diff skips the run without calling the model', async () => {
  const { store, worker, calls, runId } = await setup({ diff: '   ' });
  await worker([job(runId)]);
  assert.equal(store.state.runs[0].status, 'skipped');
  assert.equal(store.state.runs[0].error, 'empty_diff');
  assert.equal(calls.model, 0);
});

test('a finished run is left alone', async () => {
  const { store, worker, calls, runId } = await setup();
  await worker([job(runId)]);
  await worker([job(runId)]);
  assert.equal(calls.posted, 1);
  assert.equal(store.state.runs[0].attempts, 1);
});

test('critical issues still email the author who opted in', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'new-name', alertEmail: 'me@example.com' }],
  });
  const { worker, calls, runId } = await setup({ store });
  await worker([job(runId)]);
  assert.deepEqual(calls.emails, ['me@example.com']);
});

test('no critical issues -> no email', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'x', alertEmail: 'me@example.com' }],
  });
  const { worker, calls, runId } = await setup({ store, reviews: [{ summary: 'Fine.', verdict: 'COMMENT', issues: [] }] });
  await worker([job(runId)]);
  assert.equal(calls.emails.length, 0);
});

test('alert emails escape model output', async () => {
  const store = createFakeStore({
    users: [{ id: 'u1', clerkId: 'c1', githubId: 1, githubLogin: 'x', alertEmail: 'me@example.com' }],
  });
  const htmls: string[] = [];
  const { runId } = await setup({ store });
  const worker = createReviewWorker({
    store,
    github: {
      async getOctokit() { return { request: async () => ({ data: {} }) }; },
      async getPRFiles() { return { text: 'File: a.js\n+x', lineMap: new Map() }; },
      async postReviewComments() {},
    },
    reviewer: { async reviewPRDiff() { return { summary: '<img src=x onerror=alert(1)>', verdict: 'REQUEST_CHANGES', issues: [] }; } },
    mailer: { async sendAlertEmail(subject, text, html) { htmls.push(html); } },
    queue: { wakeAfter() {} },
    config,
    logger: silentLogger,
  });
  await worker([job(runId)]);
  assert.equal(htmls.length, 1);
  assert.ok(!htmls[0].includes('<img'));
});
