const test = require('node:test');
const assert = require('node:assert/strict');
const { githubAccountFrom, createIdentityResolver } = require('./identity');
const { createFakeClerk, githubAccount } = require('../testing/fakeClerk');
const { createFakeStore } = require('../testing/fakeStore');

test('user with no github external account -> null', () => {
  assert.equal(githubAccountFrom({ externalAccounts: [{ provider: 'oauth_google', providerUserId: '1', username: 'x' }] }), null);
  assert.equal(githubAccountFrom({ externalAccounts: [] }), null);
  assert.equal(githubAccountFrom({}), null);
});

test('unverified github account -> null', () => {
  assert.equal(githubAccountFrom({ externalAccounts: [githubAccount({ status: 'unverified' })] }), null);
});

test('githubAccountFrom reads providerUserId as a number, for either provider name', () => {
  assert.deepEqual(
    githubAccountFrom({ externalAccounts: [githubAccount({ id: 583231, login: 'octocat' })] }),
    { githubId: 583231, githubLogin: 'octocat' }
  );
  assert.deepEqual(
    githubAccountFrom({ externalAccounts: [githubAccount({ id: 9, login: 'x', provider: 'github' })] }),
    { githubId: 9, githubLogin: 'x' }
  );
});

test('githubAccountFrom falls back to the deprecated externalId', () => {
  const account = { provider: 'oauth_github', externalId: '12', username: 'y', verification: { status: 'verified' } };
  assert.deepEqual(githubAccountFrom({ externalAccounts: [account] }), { githubId: 12, githubLogin: 'y' });
});

test('githubAccountFrom rejects a non-numeric id or a missing login', () => {
  assert.equal(githubAccountFrom({ externalAccounts: [{ ...githubAccount(), providerUserId: 'abc' }] }), null);
  assert.equal(githubAccountFrom({ externalAccounts: [{ ...githubAccount(), username: '' }] }), null);
});

test('resolver syncs the github account into the store', async () => {
  const store = createFakeStore();
  const clerk = createFakeClerk({ user_1: [githubAccount({ id: 5, login: 'octo' })] });
  const resolve = createIdentityResolver({ clerk, store });
  const user = await resolve('user_1');
  assert.equal(user.githubId, 5);
  assert.equal(store.state.users[0].githubLogin, 'octo');
});

test('resolver returns null for a user without github, and does not cache that', async () => {
  const clerk = createFakeClerk({});
  const resolve = createIdentityResolver({ clerk, store: createFakeStore() });
  assert.equal(await resolve('user_1'), null);
  clerk.accounts.user_1 = [githubAccount()];
  assert.equal((await resolve('user_1')).githubLogin, 'octocat');
});

test('second resolve inside ttl does not call clerk again', async () => {
  let clock = 0;
  const clerk = createFakeClerk({ user_1: [githubAccount()] });
  const resolve = createIdentityResolver({ clerk, store: createFakeStore(), ttlMs: 1000, now: () => clock });
  await resolve('user_1');
  clock = 999;
  await resolve('user_1');
  assert.equal(clerk.calls.length, 1);
});

test('renamed login is re-synced after ttl', async () => {
  let clock = 0;
  const store = createFakeStore();
  const clerk = createFakeClerk({ user_1: [githubAccount({ id: 5, login: 'old-name' })] });
  const resolve = createIdentityResolver({ clerk, store, ttlMs: 1000, now: () => clock });
  await resolve('user_1');
  clerk.accounts.user_1 = [githubAccount({ id: 5, login: 'new-name' })];
  clock = 1001;
  const user = await resolve('user_1');
  assert.equal(user.githubLogin, 'new-name');
  assert.equal(store.state.users[0].githubLogin, 'new-name');
});

test('forget drops the cached user', async () => {
  const clerk = createFakeClerk({ user_1: [githubAccount()] });
  const resolve = createIdentityResolver({ clerk, store: createFakeStore() });
  await resolve('user_1');
  resolve.forget('user_1');
  await resolve('user_1');
  assert.equal(clerk.calls.length, 2);
});
