import test from 'node:test';
import assert from 'node:assert/strict';
import { createRepoAccess } from './repoAccess.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { silentLogger } from '../testing/logger.js';

type Seed = NonNullable<Parameters<typeof createFakeStore>[0]>;

const user = { id: 'u1', githubLogin: 'octocat' };
const TTL = 1000;

function review(repoName: string, installationId: number | null = 10) {
  return { repoName, installationId, prNumber: 1, issues: [] };
}

function fakeGithub(
  { readable = [], throws = false, installations = {} }:
  { readable?: string[]; throws?: boolean; installations?: Record<string, number> } = {},
) {
  const calls = {
    canRead: [] as Array<{ installationId: number; repoName: string; login: string }>,
    installationIdFor: [] as string[],
  };
  return {
    calls,
    async canRead(installationId: number, repoName: string, login: string) {
      calls.canRead.push({ installationId, repoName, login });
      if (throws) throw Object.assign(new Error('github down'), { status: 502 });
      return readable.includes(repoName);
    },
    async installationIdFor(repoName: string) {
      calls.installationIdFor.push(repoName);
      return installations[repoName] ?? null;
    },
  };
}

function setup(
  { reviews, repoAccess = [], github, clock = { now: 10_000 } }:
  { reviews: Seed['reviews']; repoAccess?: Seed['repoAccess']; github: ReturnType<typeof fakeGithub>; clock?: { now: number } },
) {
  const store = createFakeStore({ reviews, repoAccess });
  const access = createRepoAccess({ store, github, ttlMs: TTL, logger: silentLogger, now: () => clock.now });
  return { store, access, clock };
}

test('collaborator sees the repo, non-collaborator does not', async () => {
  const github = fakeGithub({ readable: ['acme/api'] });
  const { access } = setup({ reviews: [review('acme/api'), review('acme/secret')], github });
  assert.deepEqual(await access.readableRepos(user), ['acme/api']);
  assert.deepEqual(github.calls.canRead[0], { installationId: 10, repoName: 'acme/api', login: 'octocat' });
});

test('fresh cache skips github', async () => {
  const github = fakeGithub();
  const { access } = setup({
    reviews: [review('acme/api')],
    repoAccess: [{ userId: 'u1', repoName: 'acme/api', canRead: true, checkedAt: new Date(9_500) }],
    github,
  });
  assert.deepEqual(await access.readableRepos(user), ['acme/api']);
  assert.equal(github.calls.canRead.length, 0);
});

test('stale cache is rechecked and the new answer saved', async () => {
  const github = fakeGithub({ readable: [] });
  const { access, store } = setup({
    reviews: [review('acme/api')],
    repoAccess: [{ userId: 'u1', repoName: 'acme/api', canRead: true, checkedAt: new Date(8_000) }],
    github,
  });
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(github.calls.canRead.length, 1);
  assert.equal(store.state.repoAccess[0].canRead, false);
  assert.equal(store.state.repoAccess[0].checkedAt.getTime(), 10_000);
});

test('github throws with stale cache -> cached value used', async () => {
  const { access } = setup({
    reviews: [review('acme/api')],
    repoAccess: [{ userId: 'u1', repoName: 'acme/api', canRead: true, checkedAt: new Date(1) }],
    github: fakeGithub({ throws: true }),
  });
  assert.deepEqual(await access.readableRepos(user), ['acme/api']);
});

test('github throws with no cache -> repo hidden', async () => {
  const { access, store } = setup({ reviews: [review('acme/api')], github: fakeGithub({ throws: true }) });
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(store.state.repoAccess.length, 0, 'a failed check is not cached as a denial');
});

test('installationIdFor null (app uninstalled) -> repo hidden and canRead never called', async () => {
  const github = fakeGithub({ readable: ['acme/api'] });
  const { access } = setup({ reviews: [review('acme/api', null)], github });
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(github.calls.canRead.length, 0);
});

test('found installation id is persisted and used', async () => {
  const github = fakeGithub({ readable: ['acme/api'], installations: { 'acme/api': 77 } });
  const { access, store } = setup({ reviews: [review('acme/api', null)], github });
  assert.deepEqual(await access.readableRepos(user), ['acme/api']);
  assert.equal(github.calls.canRead[0].installationId, 77);
  assert.equal(store.state.reviews[0].installationId, 77);
});

test('no reviewed repos -> empty list without calling github', async () => {
  const github = fakeGithub();
  const { access } = setup({ reviews: [], github });
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(github.calls.canRead.length + github.calls.installationIdFor.length, 0);
});

test('no installation -> the denial is cached, so a second call inside the ttl asks github nothing', async () => {
  const github = fakeGithub({ readable: ['acme/api'] });
  const { access, store, clock } = setup({ reviews: [review('acme/api', null)], github });
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(store.state.repoAccess[0]?.canRead, false);
  clock.now += TTL - 1;
  assert.deepEqual(await access.readableRepos(user), []);
  assert.equal(github.calls.installationIdFor.length, 1);
});
