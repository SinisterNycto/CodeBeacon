import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from './app.js';
import { createWebhookHandler, type ReviewQueueLike, type WebhookGithub } from './webhook.js';
import { request } from './testing/http.js';
import { silentLogger } from './testing/logger.js';
import type { FeedbackTarget, RunInput } from './types.js';

const SECRET = 'webhook-secret';
const config = { githubWebhookSecret: SECRET, botMention: '@codebeacon' };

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
  const feedback: FeedbackTarget[] = [];
  const queue: ReviewQueueLike = {
    async enqueue(input) {
      inputs.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
    async enqueueFeedback(target) {
      feedback.push(target);
      if (result instanceof Error) throw result;
    },
  };
  return { queue, inputs, feedback };
}

type PrInfo = Awaited<ReturnType<WebhookGithub['getPullRequest']>>;

function fakeGithub({ pr = {}, reactionError }: { pr?: Partial<PrInfo>; reactionError?: Error } = {}) {
  const calls = { prs: [] as Array<{ owner: string; repo: string; n: number }>, reactions: [] as Array<{ id: number; content: string }>, installations: [] as number[] };
  const github: WebhookGithub = {
    async getOctokit(id) { calls.installations.push(id); return { request: async () => ({ data: {} }) }; },
    async getPullRequest(octokit, owner, repo, n) {
      calls.prs.push({ owner, repo, n });
      return { number: n, title: 'Add thing', state: 'open', draft: false, headSha: 'head1', baseSha: 'base1', author: 'octocat', authorId: 1, ...pr };
    },
    async addReaction(octokit, owner, repo, id, content) {
      calls.reactions.push({ id, content });
      if (reactionError) throw reactionError;
    },
  };
  return { github, calls };
}

function handlerApp(queue: ReviewQueueLike, github: WebhookGithub = fakeGithub().github) {
  return createApp({ logger: silentLogger, webhookHandler: createWebhookHandler({ config, queue, github }) });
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
    prAuthor: 'octocat', prAuthorId: 1, commitSha: 'abc', trigger: 'push',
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
  assert.equal((await request(app, 'POST', '/api/webhook', signedRequest(prPayload({ action: 'labeled' })))).status, 200);
  assert.equal(inputs.length, 0);
});

test('pull_request without an installation -> 400', async () => {
  const res = await request(handlerApp(fakeQueue().queue), 'POST', '/api/webhook',
    signedRequest(prPayload({ installation: undefined })));
  assert.equal(res.status, 400);
});

test('a draft pull request is ignored', async () => {
  const { queue, inputs } = fakeQueue();
  const payload = prPayload();
  (payload.pull_request as Record<string, unknown>).draft = true;
  const res = await request(handlerApp(queue), 'POST', '/api/webhook', signedRequest(payload));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ignored', reason: 'draft' });
  assert.equal(inputs.length, 0);
});

test('ready_for_review queues a push run', async () => {
  const { queue, inputs } = fakeQueue();
  const res = await request(handlerApp(queue), 'POST', '/api/webhook', signedRequest(prPayload({ action: 'ready_for_review' })));
  assert.equal(res.status, 202);
  assert.equal(inputs[0].trigger, 'push');
});

function commentPayload(
  { body = '@codebeacon review', association = 'COLLABORATOR', userType = 'User', onPr = true, action = 'created' }:
  { body?: string; association?: string; userType?: string; onPr?: boolean; action?: string } = {},
) {
  return {
    action,
    installation: { id: 10 },
    repository: { name: 'api', full_name: 'acme/api', owner: { login: 'acme' } },
    issue: { number: 7, ...(onPr ? { pull_request: { url: 'x' } } : {}) },
    comment: { id: 555, body, author_association: association, user: { login: 'maintainer', type: userType } },
  };
}

const commentRequest = (payload: unknown) => signedRequest(payload, { event: 'issue_comment' });

test('@codebeacon review from a collaborator queues a comment run for the PR head', async () => {
  const { queue, inputs } = fakeQueue();
  const { github, calls } = fakeGithub();
  const res = await request(handlerApp(queue, github), 'POST', '/api/webhook', commentRequest(commentPayload({ body: 'Thanks!\n\n@CodeBeacon   review please' })));
  assert.equal(res.status, 202);
  assert.deepEqual(calls.installations, [10]);
  assert.deepEqual(calls.prs, [{ owner: 'acme', repo: 'api', n: 7 }]);
  assert.deepEqual(inputs, [{
    deliveryId: 'delivery-1', installationId: 10, repoName: 'acme/api', prNumber: 7, prTitle: 'Add thing',
    prAuthor: 'octocat', prAuthorId: 1, commitSha: 'head1', trigger: 'comment',
  }]);
});

test('owners and members can ask too', async () => {
  for (const association of ['OWNER', 'MEMBER']) {
    const { queue, inputs } = fakeQueue();
    await request(handlerApp(queue), 'POST', '/api/webhook', commentRequest(commentPayload({ association })));
    assert.equal(inputs.length, 1, association);
  }
});

test('comments that should not trigger a review are ignored without calling github', async () => {
  const cases = [
    commentPayload({ body: 'what does @codebeacon do?' }),
    commentPayload({ body: 'mail me at me@codebeacon review' }),
    commentPayload({ body: '@codebeaconbot review' }),
    commentPayload({ association: 'CONTRIBUTOR' }),
    commentPayload({ association: 'NONE' }),
    commentPayload({ userType: 'Bot' }),
    commentPayload({ onPr: false }),
    commentPayload({ action: 'edited' }),
  ];
  for (const payload of cases) {
    const { queue, inputs } = fakeQueue();
    const { github, calls } = fakeGithub();
    const res = await request(handlerApp(queue, github), 'POST', '/api/webhook', commentRequest(payload));
    assert.equal(res.status, 200, JSON.stringify(payload.comment));
    assert.equal(res.body.status, 'ignored');
    assert.equal(inputs.length, 0);
    assert.equal(calls.prs.length, 0);
  }
});

test('a review comment on a closed PR is ignored', async () => {
  const { queue, inputs } = fakeQueue();
  const { github } = fakeGithub({ pr: { state: 'closed' } });
  const res = await request(handlerApp(queue, github), 'POST', '/api/webhook', commentRequest(commentPayload()));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ignored', reason: 'pr_closed' });
  assert.equal(inputs.length, 0);
});

test('a queued comment run gets an eyes reaction; a failed reaction still answers 202', async () => {
  const { queue } = fakeQueue();
  const ok = fakeGithub();
  await request(handlerApp(queue, ok.github), 'POST', '/api/webhook', commentRequest(commentPayload()));
  assert.deepEqual(ok.calls.reactions, [{ id: 555, content: 'eyes' }]);

  const failing = fakeGithub({ reactionError: Object.assign(new Error('nope'), { status: 403 }) });
  const res = await request(handlerApp(fakeQueue().queue, failing.github), 'POST', '/api/webhook', commentRequest(commentPayload()));
  assert.equal(res.status, 202);
});

test('a duplicate comment run gets no reaction', async () => {
  const { github, calls } = fakeGithub();
  await request(handlerApp(fakeQueue({ outcome: 'duplicate', runId: 'r' }).queue, github), 'POST', '/api/webhook', commentRequest(commentPayload()));
  assert.equal(calls.reactions.length, 0);
});

test('github failing while reading the PR -> 500 so github redelivers', async () => {
  const github: WebhookGithub = {
    ...fakeGithub().github,
    async getPullRequest() { throw Object.assign(new Error('bad gateway'), { status: 502 }); },
  };
  const res = await request(handlerApp(fakeQueue().queue, github), 'POST', '/api/webhook', commentRequest(commentPayload()));
  assert.equal(res.status, 500);
});

const prTarget = { installationId: 10, repoName: 'acme/api', prNumber: 7 };
const threadRequest = (action: string, overrides: Record<string, unknown> = {}) => (
  signedRequest(prPayload({ action, thread: { node_id: 't' }, ...overrides }), { event: 'pull_request_review_thread' })
);

test('a closed pull request queues a feedback sync and no review', async () => {
  const { queue, inputs, feedback } = fakeQueue();
  const payload = prPayload({ action: 'closed' });
  (payload.pull_request as Record<string, unknown>).draft = true; // turned back into a draft, then closed
  const res = await request(handlerApp(queue), 'POST', '/api/webhook', signedRequest(payload));
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { status: 'queued' });
  assert.deepEqual(feedback, [prTarget]);
  assert.equal(inputs.length, 0);
});

test('a resolved or unresolved review thread queues a feedback sync', async () => {
  for (const action of ['resolved', 'unresolved']) {
    const { queue, inputs, feedback } = fakeQueue();
    const res = await request(handlerApp(queue), 'POST', '/api/webhook', threadRequest(action));
    assert.equal(res.status, 202, action);
    assert.deepEqual(feedback, [prTarget]);
    assert.equal(inputs.length, 0);
  }
});

test('other review thread actions are ignored; a payload without an installation is rejected', async () => {
  const { queue, feedback } = fakeQueue();
  const app = handlerApp(queue);
  assert.equal((await request(app, 'POST', '/api/webhook', threadRequest('created'))).status, 200);
  assert.equal((await request(app, 'POST', '/api/webhook', threadRequest('resolved', { installation: undefined }))).status, 400);
  assert.equal(feedback.length, 0);
});

test('a feedback sync that cannot be queued -> 500', async () => {
  const res = await request(handlerApp(fakeQueue(new Error('db down')).queue), 'POST', '/api/webhook', threadRequest('resolved'));
  assert.equal(res.status, 500);
});
