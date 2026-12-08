import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createApiRouter } from './api.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { createFakeGithub, prFile, type FakeGithubOptions } from '../testing/fakeGithub.js';
import { createFakeClerk, githubAccount } from '../testing/fakeClerk.js';
import { createIdentityResolver } from '../auth/identity.js';
import { request } from '../testing/http.js';
import { silentLogger } from '../testing/logger.js';

function setup(options: FakeGithubOptions = {}) {
  const store = createFakeStore({
    reviews: [
      { id: 'mine', repoName: 'acme/api', prNumber: 1, commitSha: 'a', installationId: 10, issues: [{ file: 'src/a.ts', line: 1 }] },
      { id: 'theirs', repoName: 'acme/secret', prNumber: 2, commitSha: 'b', installationId: 10, issues: [] },
    ],
  });
  const clerk = createFakeClerk({ clerk_alice: [githubAccount({ id: 1, login: 'alice' })] });
  const { github, calls } = createFakeGithub(options);
  const app = createApp({
    logger: silentLogger,
    store,
    webhookHandler: (req, res) => res.sendStatus(204),
    apiRouter: createApiRouter({
      store,
      resolveIdentity: createIdentityResolver({ clerk, store }),
      repoAccess: { readableRepos: async () => ['acme/api'] },
      github,
      logger: silentLogger,
    }),
    verifySession: async (token) => (token === 'alice' ? 'clerk_alice' : null),
  });
  const get = (path: string) => request(app, 'GET', path, { headers: { authorization: 'Bearer alice' } });
  return { get, store, calls };
}

const NOT_FOUND = { error: 'not_found' };

test('GET /api/repos summarises only readable repositories', async () => {
  const { get } = setup();
  const res = await get('/api/repos');
  assert.deepEqual(res.body.map((r: { repoName: string }) => r.repoName), ['acme/api']);
  assert.equal(res.body[0].reviews, 1);
});

test('GET /api/pulls lists a readable repository and 404s otherwise', async () => {
  const { get } = setup();
  const res = await get('/api/pulls?repo=acme%2Fapi');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((p: { prNumber: number }) => p.prNumber), [1]);
  for (const path of ['/api/pulls?repo=acme%2Fsecret', '/api/pulls', '/api/pulls?repo=a&repo=b']) {
    const denied = await get(path);
    assert.equal(denied.status, 404, path);
    assert.deepEqual(denied.body, NOT_FOUND);
  }
});

test('one review and its diff are only served for readable repositories', async () => {
  const { get, calls } = setup({ compare: { status: 'ahead', files: [prFile('src/a.ts')] } });
  assert.equal((await get('/api/reviews/mine')).body.id, 'mine');
  assert.equal((await get('/api/reviews/mine/diff')).body.files[0].filename, 'src/a.ts');
  const asked = calls.compares.length;
  for (const path of ['/api/reviews/theirs', '/api/reviews/theirs/diff', '/api/reviews/nope', '/api/reviews/nope/diff']) {
    const denied = await get(path);
    assert.equal(denied.status, 404, path);
    assert.deepEqual(denied.body, NOT_FOUND);
  }
  assert.equal(calls.compares.length, asked);
});

test('GET /api/config reads the file from the default branch', async () => {
  const { get, calls } = setup({ configs: { HEAD: 'severity_threshold: warning\nnope: 1\n' } });
  const res = await get('/api/config?repo=acme%2Fapi');
  assert.equal(res.status, 200);
  assert.equal(res.body.found, true);
  assert.equal(res.body.path, '.codebeacon.yml');
  assert.equal(res.body.config.severityThreshold, 'warning');
  assert.equal(res.body.warnings.length, 1);
  assert.deepEqual(calls.configRefs, ['HEAD']);
});

test('GET /api/config without a file shows the defaults; unreadable is 404; a GitHub failure is 502', async () => {
  const missing = await setup().get('/api/config?repo=acme%2Fapi');
  assert.equal(missing.body.found, false);
  assert.equal(missing.body.config.severityThreshold, 'suggestion');
  assert.equal((await setup().get('/api/config?repo=acme%2Fsecret')).status, 404);
  const down = await setup({ fail: { getRepoConfigText: new Error('boom') } }).get('/api/config?repo=acme%2Fapi');
  assert.equal(down.status, 502);
  assert.deepEqual(down.body, { error: 'config_unavailable' });
});

test('GET /api/insights has a daily series', async () => {
  const res = await setup().get('/api/insights');
  assert.deepEqual(res.body.daily, []);
});
