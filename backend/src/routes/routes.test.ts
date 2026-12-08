import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createApiRouter } from './api.js';
import { createFakeStore, type FakeStore } from '../testing/fakeStore.js';
import { createFakeGithub, findingComment } from '../testing/fakeGithub.js';
import { createFakeClerk, githubAccount } from '../testing/fakeClerk.js';
import { createIdentityResolver } from '../auth/identity.js';
import { request } from '../testing/http.js';
import { silentLogger } from '../testing/logger.js';

const sessions: Record<string, string> = { alice: 'clerk_alice', bob: 'clerk_bob' };
const verifySession = async (token: string) => sessions[token] ?? null;

function setup() {
  const store = createFakeStore({
    reviews: [
      { repoName: 'acme/api', prNumber: 1, commitSha: 'a', installationId: 10, issues: [{ severity: 'critical' }] },
      { repoName: 'acme/secret', prNumber: 2, commitSha: 'b', installationId: 10, issues: [] },
    ],
  });
  // alice has GitHub linked; bob signed up with email only.
  const clerk = createFakeClerk({ clerk_alice: [githubAccount({ id: 1, login: 'alice' })] });
  const resolveIdentity = createIdentityResolver({ clerk, store });
  const repoAccess = { readableRepos: async (user: { githubLogin: string | null }) => (user.githubLogin === 'alice' ? ['acme/api'] : []) };
  const app = createApp({
    logger: silentLogger,
    store,
    webhookHandler: (req, res) => res.sendStatus(204),
    apiRouter: createApiRouter({ store, resolveIdentity, repoAccess, github: createFakeGithub().github, logger: silentLogger }),
    verifySession,
  });
  const as = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
  return { app, store, as };
}

test('GET /api/me without linked github -> 403 github_not_linked', async () => {
  const { app, as } = setup();
  const res = await request(app, 'GET', '/api/me', as('bob'));
  assert.equal(res.status, 403);
  assert.deepEqual(res.body, { error: 'github_not_linked' });
});

test('GET /api/me returns the verified login and alert email', async () => {
  const { app, as } = setup();
  const res = await request(app, 'GET', '/api/me', as('alice'));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { githubLogin: 'alice', alertEmail: null });
});

test('GET /api/reviews returns only readable repos\' reviews', async () => {
  const { app, as } = setup();
  const res = await request(app, 'GET', '/api/reviews', as('alice'));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((r: { repoName: string }) => r.repoName), ['acme/api']);
});

test('GET /api/reviews?repo=<unreadable> -> 404', async () => {
  const { app, as } = setup();
  const res = await request(app, 'GET', '/api/reviews?repo=acme%2Fsecret', as('alice'));
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'not_found' });
});

test('GET /api/reviews?repo=<readable> filters to that repo', async () => {
  const { app, as } = setup();
  const res = await request(app, 'GET', '/api/reviews?repo=acme%2Fapi', as('alice'));
  assert.deepEqual(res.body.map((r: { repoName: string }) => r.repoName), ['acme/api']);
});

test('GET /api/repos and /api/stats are scoped to readable repos', async () => {
  const { app, as } = setup();
  assert.deepEqual((await request(app, 'GET', '/api/repos', as('alice'))).body.map((r: { repoName: string }) => r.repoName), ['acme/api']);
  assert.deepEqual((await request(app, 'GET', '/api/stats', as('alice'))).body, {
    totalReviews: 1, totalIssues: 1, critical: 1, warning: 0, suggestion: 0,
  });
});

test('PATCH /api/me with an invalid email -> 400 invalid_email', async () => {
  const { app, as } = setup();
  for (const alertEmail of ['not-an-email', 'a b@c.com', `${'x'.repeat(250)}@b.co`, 42, undefined]) {
    const res = await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail } });
    assert.equal(res.status, 400, `expected 400 for ${String(alertEmail).slice(0, 20)}`);
    assert.deepEqual(res.body, { error: 'invalid_email' });
  }
});

test('PATCH /api/me saves a valid email and GET reflects it', async () => {
  const { app, as } = setup();
  const saved = await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail: ' me@example.com ' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.alertEmail, 'me@example.com');
  assert.equal((await request(app, 'GET', '/api/me', as('alice'))).body.alertEmail, 'me@example.com');
});

test('PATCH /api/me with null or empty string clears the alert email', async () => {
  const { app, as, store } = setup();
  await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail: 'me@example.com' } });
  await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail: null } });
  assert.equal(store.state.users[0].alertEmail, null);
  await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail: 'me@example.com' } });
  await request(app, 'PATCH', '/api/me', { ...as('alice'), body: { alertEmail: '' } });
  assert.equal(store.state.users[0].alertEmail, null);
});

test('old user and author routes are gone', async () => {
  const { app, as } = setup();
  assert.equal((await request(app, 'GET', '/api/users/clerk_alice', as('alice'))).status, 404);
  assert.equal((await request(app, 'POST', '/api/users', { ...as('alice'), body: {} })).status, 404);
  const byAuthor = await request(app, 'GET', '/api/reviews?author=someone', as('alice'));
  assert.deepEqual(byAuthor.body.map((r: { repoName: string }) => r.repoName), ['acme/api'], 'author parameter is ignored');
});

/** One finished, metered run with feedback on a repo. */
async function recorded(store: FakeStore, repoName: string, id: bigint) {
  const { run } = await store.admitRun(
    { deliveryId: `d-${id}`, installationId: 10, repoName, prNumber: 3, prTitle: 't', prAuthor: 'octocat', prAuthorId: 1, commitSha: `s${id}` },
    { dailyLimit: 9, since: new Date(0) }, async () => {},
  );
  await store.startRun(run.id);
  await store.setCheckRunId(run.id, 9_876_543_210n);
  await store.recordModelCalls(run.id, [{
    provider: 'groq', model: 'openai/gpt-oss-120b', purpose: 'review',
    inputTokens: 100, outputTokens: 20, latencyMs: 900, ok: true, costUsd: 0.5,
  }]);
  await store.completeRun(run.id, { verdict: 'COMMENT', summary: 'ok', issues: [] });
  await store.saveBotComments(repoName, 3, [findingComment({ id: 3_000_000_000n + id, thumbsUp: 1 })], new Date());
}

test('GET /api/insights adds up only the repos the user can read', async () => {
  const { app, as, store } = setup();
  await recorded(store, 'acme/api', 1n);
  await recorded(store, 'acme/secret', 2n);
  for (const path of ['/api/insights', '/api/insights?repo=acme%2Fapi']) {
    const res = await request(app, 'GET', path, as('alice'));
    assert.equal(res.status, 200, path);
    assert.equal(res.body.feedback.comments, 1);
    assert.equal(res.body.feedback.acceptanceRate, 1);
    assert.deepEqual(Object.keys(res.body), ['feedback']);
  }
});

test('GET /api/insights?repo=<unreadable> -> 404, and without a session -> 401', async () => {
  const { app, as, store } = setup();
  await recorded(store, 'acme/secret', 2n);
  const res = await request(app, 'GET', '/api/insights?repo=acme%2Fsecret', as('alice'));
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'not_found' });
  assert.equal((await request(app, 'GET', '/api/insights', {})).status, 401);
});

test('reviews say which model ran and how long, never what it cost', async () => {
  const { app, as, store } = setup();
  await recorded(store, 'acme/api', 1n);
  const list = await request(app, 'GET', '/api/reviews', as('alice'));
  assert.equal(list.status, 200);
  const ran = list.body.find((r: { commitSha: string }) => r.commitSha === 's1');
  assert.deepEqual(Object.keys(ran.usage).sort(), ['models', 'runMs']);
  assert.equal(list.body.find((r: { commitSha: string }) => r.commitSha === 'a').usage, null);
  const one = await request(app, 'GET', `/api/reviews/${ran.id}`, as('alice'));
  assert.deepEqual(one.body.usage, ran.usage);
  assert.ok(!/cost|token/i.test(JSON.stringify([list.body, one.body])));
});
