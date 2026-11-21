const GITHUB_PROVIDERS = new Set(['github', 'oauth_github']);

/**
 * The GitHub account a Clerk user signed in with or linked through OAuth.
 * Clerk verified it with GitHub, so unlike a typed-in username it proves the
 * user owns the account. Returns null if there is no verified GitHub account.
 */
function githubAccountFrom(clerkUser) {
  const accounts = Array.isArray(clerkUser?.externalAccounts) ? clerkUser.externalAccounts : [];
  const account = accounts.find((candidate) => (
    GITHUB_PROVIDERS.has(candidate?.provider)
    && (!candidate.verification || candidate.verification.status === 'verified')
  ));
  if (!account) return null;

  const rawId = account.providerUserId ?? account.externalId;
  const githubId = /^\d+$/.test(String(rawId ?? '')) ? Number(rawId) : NaN;
  const githubLogin = typeof account.username === 'string' ? account.username.trim() : '';
  if (!Number.isSafeInteger(githubId) || githubId <= 0 || !githubLogin) return null;
  return { githubId, githubLogin };
}

/**
 * resolve(clerkUserId) -> stored User with a verified GitHub identity, or null.
 * Results are cached for ttlMs so most requests skip the Clerk API; a missing
 * GitHub account is not cached, so linking one takes effect immediately.
 */
function createIdentityResolver({ clerk, store, ttlMs = 5 * 60 * 1000, now = Date.now }) {
  const cache = new Map();

  async function resolve(clerkUserId) {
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

  resolve.forget = (clerkUserId) => cache.delete(clerkUserId);
  return resolve;
}

function requireGithubUser(resolve) {
  return async function githubUserMiddleware(req, res, next) {
    const user = await resolve(req.clerkUserId);
    if (!user) return res.status(403).json({ error: 'github_not_linked' });
    req.user = user;
    return next();
  };
}

module.exports = { githubAccountFrom, createIdentityResolver, requireGithubUser };
