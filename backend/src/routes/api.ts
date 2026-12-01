import express, { type Router } from 'express';
import { requireGithubUser, type IdentityResolver } from '../auth/identity.js';
import type { RepoAccess } from '../auth/repoAccess.js';
import type { Store } from '../types.js';
import { createMeRouter } from './me.js';
import { createReviewsRouter } from './reviews.js';

/**
 * Dashboard API. createApp has already verified the Clerk session; every
 * route here also needs a verified GitHub account (req.user).
 */
export function createApiRouter(
  { store, resolveIdentity, repoAccess }:
  { store: Store; resolveIdentity: IdentityResolver; repoAccess: RepoAccess },
): Router {
  const router = express.Router();
  router.use(requireGithubUser(resolveIdentity));
  router.use(createMeRouter({ store, resolveIdentity }));
  router.use(createReviewsRouter({ store, repoAccess }));
  return router;
}
