/**
 * Minimal stand-in for the Clerk backend client: users.getUser only.
 * accounts maps clerk user id -> externalAccounts array.
 */
function githubAccount({ id = 1, login = 'octocat', provider = 'oauth_github', status = 'verified' } = {}) {
  return { provider, providerUserId: String(id), username: login, verification: { status } };
}

function createFakeClerk(accounts = {}) {
  const calls = [];
  return {
    calls,
    accounts,
    users: {
      async getUser(userId) {
        calls.push(userId);
        return { id: userId, externalAccounts: accounts[userId] ?? [] };
      },
    },
  };
}

module.exports = { createFakeClerk, githubAccount };
