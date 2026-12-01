import type { ClerkLike, ClerkExternalAccount } from '../auth/identity.js';

/**
 * Minimal stand-in for the Clerk backend client: users.getUser only.
 * accounts maps clerk user id -> externalAccounts array.
 */
export function githubAccount(
  { id = 1, login = 'octocat', provider = 'oauth_github', status = 'verified' }:
  { id?: number; login?: string; provider?: string; status?: string } = {},
): ClerkExternalAccount {
  return { provider, providerUserId: String(id), username: login, verification: { status } };
}

export function createFakeClerk(accounts: Record<string, ClerkExternalAccount[]> = {}) {
  const calls: string[] = [];
  const clerk = {
    calls,
    accounts,
    users: {
      async getUser(userId: string) {
        calls.push(userId);
        return { id: userId, externalAccounts: accounts[userId] ?? [] };
      },
    },
  } satisfies ClerkLike & { calls: string[]; accounts: Record<string, ClerkExternalAccount[]> };
  return clerk;
}
