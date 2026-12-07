import express, { type Router } from 'express';
import type { RepoAccess } from '../auth/repoAccess.js';
import type { Store, User } from '../types.js';

/**
 * Review data, limited to repositories GitHub says the user can read.
 */
export function createReviewsRouter({ store, repoAccess }: { store: Store; repoAccess: RepoAccess }): Router {
  const router = express.Router();

  router.get('/repos', async (req, res) => {
    res.json(await repoAccess.readableRepos(req.user as User));
  });

  router.get('/reviews', async (req, res) => {
    const repoNames = await repoAccess.readableRepos(req.user as User);
    const { repo } = req.query;
    if (repo !== undefined && (typeof repo !== 'string' || !repoNames.includes(repo))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(await store.listReviews({ repoNames, repo }));
  });

  router.get('/stats', async (req, res) => {
    res.json(await store.reviewStats(await repoAccess.readableRepos(req.user as User)));
  });

  // Whether the reviews are wanted, and what they cost.
  router.get('/insights', async (req, res) => {
    const repoNames = await repoAccess.readableRepos(req.user as User);
    const { repo } = req.query;
    if (repo !== undefined && (typeof repo !== 'string' || !repoNames.includes(repo))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const names = repo === undefined ? repoNames : [repo];
    const [feedback, usage] = await Promise.all([store.feedbackStats(names), store.usageStats(names)]);
    res.json({ feedback, usage });
  });

  return router;
}
