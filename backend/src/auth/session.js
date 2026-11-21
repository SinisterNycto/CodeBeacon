const clerk = require('@clerk/backend');

/**
 * Returns verify(token) -> clerk user id, or null if the token isn't a valid
 * Clerk session for this app. Never throws, so callers can treat null as 401.
 */
function createSessionVerifier({ secretKey, authorizedParties = [], verifyToken = clerk.verifyToken }) {
  const options = { secretKey };
  if (authorizedParties.length) options.authorizedParties = authorizedParties;

  return async function verify(token) {
    try {
      const result = await verifyToken(token, options);
      if (!result || result.errors) return null;
      const payload = result.data ?? result;
      return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    } catch {
      return null;
    }
  };
}

function requireSession(verify) {
  return async function sessionMiddleware(req, res, next) {
    const header = req.get('authorization') || '';
    const match = header.match(/^Bearer\s+(\S+)$/i);
    const clerkUserId = match ? await verify(match[1]) : null;
    if (!clerkUserId) return res.status(401).json({ error: 'unauthorized' });
    req.clerkUserId = clerkUserId;
    return next();
  };
}

module.exports = { createSessionVerifier, requireSession };
