import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from './app.js';
import { createWebhookHandler, type ReviewQueueLike } from './webhook.js';
import { request } from './testing/http.js';
import { silentLogger } from './testing/logger.js';
import type { RunInput } from './types.js';

const SECRET = 'webhook-secret';
const config = { githubWebhookSecret: SECRET };

function sign(raw: string) {
  return `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;
}

function prPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: 'opened',
    installation: { id: 10 },
    repository: { name: 'api', full_name: 'acme/api', owner: { login: 'acme' } },
    pull_request: { number: 7, title: 'Add thing', user: { login: 'octocat', id: 1 }, head: { sha: 'abc' } },
    ...overrides,
  };
}

function fakeQueue(result: Awaited<ReturnType<ReviewQueueLike['enqueue']>> | Error = { outcome: 'queued', runId: 'run_1' }) {
  const inputs: RunInput[] = [];
  const queue: ReviewQueueLike = {
    async enqueue(input) {
      inputs.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { queue, inputs };
}

function handlerApp(queue: ReviewQueueLike) {
  return createApp({ logger: silentLogger, webhookHandler: createWebhookHandler({ config, queue }) });
}

function signedRequest(
  payload: unknown,
  { event = 'pull_request', contentType = 'application/json', signature, delivery = 'delivery-1' }:
  { event?: string; contentType?: string; signature?: string; delivery?: string | null } = {},
) {
  const raw = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'content-type': contentType,
    'x-github-event': event,
    'x-hub-signature-256': signature ?? sign(raw),
  };
  if (delivery) headers['x-github-delivery'] = delivery;
  return { rawBody: raw, headers };
}

test('form-encoded webhook -> 415', async () => {
  const res = await request(handlerApp(fakeQueue().queue), 'POST', '/api/webhook', {
    rawBody: 'payload=%7B%7D',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-github-event': 'ping' },
  });
  assert.equal(res.status, 415);
});

test('bad signature -> 401 and nothing is queued', async () => {
  const { queue, inputs } = fakeQueue();
  const res = await request(handlerApp(queue), 'POST', '/api/webhook',
    signedRequest(prPayload(), { signature: 'sha256=deadbeef' }));
  assert.equal(res.status, 401);
  assert.equal(inputs.length, 0);
});

test('signed pull_request opened -> 202 with the outcome, after the run is queued', async () => {
  const { queue, inputs } = fakeQueue();
  const res = await request(handlerApp(queue), 'POST', '/api/webhook', signedRequest(prPayload()));
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { status: 'queued', runId: 'run_1' });
  assert.deepEqual(inputs, [{
    deliveryId: 'delivery-1', installationId: 10, repoName: 'acme/api', prNumber: 7, prTitle: 'Add thing',
    prAuthor: 'octocat', prAuthorId: 1, commitSha: 'abc',
  }]);
});

test('duplicate and skipped outcomes are reported to github as 202 too', async () => {
  for (const outcome of ['duplicate', 'skipped'] as const) {
    const res = await request(handlerApp(fakeQueue({ outcome, runId: 'run_1' }).queue), 'POST', '/api/webhook', signedRequest(prPayload()));
    assert.equal(res.status, 202);
    assert.equal(res.body.status, outcome);
  }
});

test('missing delivery id -> 400', async () => {
  const { queue, inputs } = fakeQueue();
  const res = await request(handlerApp(queue), 'POST', '/api/webhook', signedRequest(prPayload(), { delivery: null }));
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'missing_delivery_id' });
  assert.equal(inputs.length, 0);
});

test('queue failure -> 500 so github can redeliver', async () => {
  const res = await request(handlerApp(fakeQueue(new Error('db down')).queue), 'POST', '/api/webhook', signedRequest(prPayload()));
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: 'internal_error' });
});

test('other events and actions are acknowledged and never touch the queue', async () => {
  const { queue, inputs } = fakeQueue();
  const app = handlerApp(queue);
  assert.equal((await request(app, 'POST', '/api/webhook', signedRequest({ zen: 'hi' }, { event: 'ping' }))).status, 200);
  assert.equal((await request(app, 'POST', '/api/webhook', signedRequest(prPayload({ action: 'closed' })))).status, 200);
  assert.equal(inputs.length, 0);
});

test('pull_request without an installation -> 400', async () => {
  const res = await request(handlerApp(fakeQueue().queue), 'POST', '/api/webhook',
    signedRequest(prPayload({ installation: undefined })));
  assert.equal(res.status, 400);
});
