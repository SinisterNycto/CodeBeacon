import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createApiRouter } from './api.js';
import { createFakeStore } from '../testing/fakeStore.js';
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
    apiRouter: createApiRouter({ store, resolveIdentity, repoAccess }),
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
  assert.deepEqual((await request(app, 'GET', '/api/repos', as('alice'))).body, ['acme/api']);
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
