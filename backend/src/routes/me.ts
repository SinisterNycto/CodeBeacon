import express, { type Router } from 'express';
import type { IdentityResolver } from '../auth/identity.js';
import type { Store, User } from '../types.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

// undefined means "invalid"; null means "clear the alert email".
export function parseAlertEmail(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > MAX_EMAIL_LENGTH || !EMAIL.test(trimmed)) return undefined;
  return trimmed;
}

function profile(user: User) {
  return { githubLogin: user.githubLogin, alertEmail: user.alertEmail ?? null };
}

export function createMeRouter(
  { store, resolveIdentity }: { store: Store; resolveIdentity: IdentityResolver },
): Router {
  const router = express.Router();

  router.get('/me', (req, res) => {
    res.json(profile(req.user as User));
  });

  router.patch('/me', async (req, res) => {
    const alertEmail = parseAlertEmail(req.body?.alertEmail);
    if (alertEmail === undefined) {
      res.status(400).json({ error: 'invalid_email' });
      return;
    }
    const updated = await store.updateAlertEmail((req.user as User).clerkId, alertEmail);
    resolveIdentity.forget(req.clerkUserId as string);
    res.json(profile(updated));
  });

  return router;
}
