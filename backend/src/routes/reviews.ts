import express, { type Request, type Response, type Router } from 'express';
import type { RepoAccess } from '../auth/repoAccess.js';
import type { Logger } from '../logger.js';
import { reviewDiff, type DiffGithub } from '../review/diff.js';
import type { ReviewWithUsage, Store, User } from '../types.js';

// Tokens and cost are the operator's business, not the reader's: they stay in
// the database and never go into a response.
const forReader = ({ usage, ...review }: ReviewWithUsage) => ({
  ...review,
  usage: usage && { models: usage.models, runMs: usage.runMs },
});

/**
 * Review data, limited to repositories GitHub says the user can read.
 */
export function createReviewsRouter(
  { store, repoAccess, github, logger }: { store: Store; repoAccess: RepoAccess; github: DiffGithub; logger: Logger },
): Router {
  const router = express.Router();

  // A review in a repository the user can't read looks exactly like no review.
  async function readableReview(req: Request<{ id: string }>, res: Response): Promise<ReviewWithUsage | null> {
    const [review, repoNames] = await Promise.all([
      store.getReview(req.params.id), repoAccess.readableRepos(req.user as User),
    ]);
    if (review && repoNames.includes(review.repoName)) return review;
    res.status(404).json({ error: 'not_found' });
    return null;
  }

  router.get('/reviews', async (req, res) => {
    const repoNames = await repoAccess.readableRepos(req.user as User);
    const { repo } = req.query;
    if (repo !== undefined && (typeof repo !== 'string' || !repoNames.includes(repo))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json((await store.listReviews({ repoNames, repo })).map(forReader));
  });

  router.get('/reviews/:id', async (req, res) => {
    const review = await readableReview(req, res);
    if (review) res.json(forReader(review));
  });

  router.get('/reviews/:id/diff', async (req, res) => {
    const review = await readableReview(req, res);
    if (review) res.json(await reviewDiff({ github, logger }, review));
  });

  router.get('/stats', async (req, res) => {
    res.json(await store.reviewStats(await repoAccess.readableRepos(req.user as User)));
  });

  // Whether the reviews are wanted.
  router.get('/insights', async (req, res) => {
    const repoNames = await repoAccess.readableRepos(req.user as User);
    const { repo } = req.query;
    if (repo !== undefined && (typeof repo !== 'string' || !repoNames.includes(repo))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ feedback: await store.feedbackStats(repo === undefined ? repoNames : [repo]) });
  });

  return router;
}
