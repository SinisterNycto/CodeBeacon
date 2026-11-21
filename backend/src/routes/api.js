const express = require('express');
const { requireGithubUser } = require('../auth/identity');
const { createMeRouter } = require('./me');
const { createReviewsRouter } = require('./reviews');

/**
 * Dashboard API. createApp has already verified the Clerk session; every
 * route here also needs a verified GitHub account (req.user).
 */
function createApiRouter({ store, resolveIdentity, repoAccess }) {
  const router = express.Router();
  router.use(requireGithubUser(resolveIdentity));
  router.use(createMeRouter({ store, resolveIdentity }));
  router.use(createReviewsRouter({ store, repoAccess }));
  return router;
}

module.exports = { createApiRouter };
