import type { RequestHandler } from 'express';
import type { Store, User } from '../types.js';

const GITHUB_PROVIDERS = new Set(['github', 'oauth_github']);

/** The parts of a Clerk external account we read. */
export interface ClerkExternalAccount {
  provider?: string;
  providerUserId?: string | null;
  externalId?: string | null;
  username?: string | null;
  verification?: { status?: string } | null;
}

/** The part of the Clerk backend client we use. */
export interface ClerkLike {
  users: {
    getUser(userId: string): Promise<{ externalAccounts?: ClerkExternalAccount[] | null }>;
  };
}

/**
 * The GitHub account a Clerk user signed in with or linked through OAuth.
 * Clerk verified it with GitHub, so unlike a typed-in username it proves the
 * user owns the account. Returns null if there is no verified GitHub account.
 */
export function githubAccountFrom(
  clerkUser: { externalAccounts?: ClerkExternalAccount[] | null } | null | undefined,
): { githubId: number; githubLogin: string } | null {
  const accounts = Array.isArray(clerkUser?.externalAccounts) ? clerkUser.externalAccounts : [];
  const account = accounts.find((candidate) => (
    GITHUB_PROVIDERS.has(candidate?.provider ?? '')
    && (!candidate.verification || candidate.verification.status === 'verified')
  ));
  if (!account) return null;

  const rawId = account.providerUserId ?? account.externalId;
  const githubId = /^\d+$/.test(String(rawId ?? '')) ? Number(rawId) : NaN;
  const githubLogin = typeof account.username === 'string' ? account.username.trim() : '';
  if (!Number.isSafeInteger(githubId) || githubId <= 0 || !githubLogin) return null;
  return { githubId, githubLogin };
}

export interface IdentityResolver {
  (clerkUserId: string): Promise<User | null>;
  forget(clerkUserId: string): void;
}

/**
 * resolve(clerkUserId) -> stored User with a verified GitHub identity, or null.
 * Results are cached for ttlMs so most requests skip the Clerk API; a missing
 * GitHub account is not cached, so linking one takes effect immediately.
 * The cache is per process, which is fine while the backend runs as one instance.
 */
export function createIdentityResolver(
  { clerk, store, ttlMs = 5 * 60 * 1000, now = Date.now }:
  { clerk: ClerkLike; store: Store; ttlMs?: number; now?: () => number },
): IdentityResolver {
  const cache = new Map<string, { user: User; expiresAt: number }>();

  async function resolve(clerkUserId: string): Promise<User | null> {
    const cached = cache.get(clerkUserId);
    if (cached && cached.expiresAt > now()) return cached.user;

    const account = githubAccountFrom(await clerk.users.getUser(clerkUserId));
    if (!account) {
      cache.delete(clerkUserId);
      return null;
    }
    const user = await store.syncUser({ clerkId: clerkUserId, ...account });
    cache.set(clerkUserId, { user, expiresAt: now() + ttlMs });
    return user;
  }

  return Object.assign(resolve, {
    forget: (clerkUserId: string) => { cache.delete(clerkUserId); },
  });
}

export function requireGithubUser(resolve: IdentityResolver): RequestHandler {
  return async function githubUserMiddleware(req, res, next) {
    const user = await resolve(req.clerkUserId as string);
    if (!user) {
      res.status(403).json({ error: 'github_not_linked' });
      return;
    }
    req.user = user;
    next();
  };
}
