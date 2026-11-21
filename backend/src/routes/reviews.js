const express = require('express');

/**
 * Review data, limited to repositories GitHub says the user can read.
 */
function createReviewsRouter({ store, repoAccess }) {
  const router = express.Router();

  router.get('/repos', async (req, res) => {
    res.json(await repoAccess.readableRepos(req.user));
  });

  router.get('/reviews', async (req, res) => {
    const repoNames = await repoAccess.readableRepos(req.user);
    const { repo } = req.query;
    if (repo !== undefined && (typeof repo !== 'string' || !repoNames.includes(repo))) {
      return res.status(404).json({ error: 'not_found' });
    }
    return res.json(await store.listReviews({ repoNames, repo }));
  });

  router.get('/stats', async (req, res) => {
    res.json(await store.reviewStats(await repoAccess.readableRepos(req.user)));
  });

  return router;
}

module.exports = { createReviewsRouter };
