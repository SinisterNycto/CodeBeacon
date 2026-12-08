import { verifyToken as clerkVerifyToken } from '@clerk/backend';
import type { RequestHandler } from 'express';

export type SessionVerifier = (token: string) => Promise<string | null>;

type VerifyToken = (token: string, options: { secretKey: string; authorizedParties?: string[] }) => Promise<unknown>;

/**
 * Returns verify(token) -> clerk user id, or null if the token isn't a valid
 * Clerk session for this app. Never throws, so callers can treat null as 401.
 */
export function createSessionVerifier(
  { secretKey, authorizedParties = [], verifyToken = clerkVerifyToken as VerifyToken }:
  { secretKey: string; authorizedParties?: string[]; verifyToken?: VerifyToken },
): SessionVerifier {
  const options: { secretKey: string; authorizedParties?: string[] } = { secretKey };
  if (authorizedParties.length) options.authorizedParties = authorizedParties;

  return async function verify(token) {
    try {
      const result = (await verifyToken(token, options)) as { errors?: unknown; data?: { sub?: unknown }; sub?: unknown } | null;
      if (!result || result.errors) return null;
      const payload = result.data ?? result;
      return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    } catch {
      return null;
    }
  };
}

export function requireSession(verify: SessionVerifier): RequestHandler {
  return async function sessionMiddleware(req, res, next) {
    const header = req.get('authorization') || '';
    const match = header.match(/^Bearer\s+(\S+)$/i);
    const clerkUserId = match ? await verify(match[1]) : null;
    if (!clerkUserId) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    req.clerkUserId = clerkUserId;
    next();
  };
}
