const express = require('express');

// Temporary: the pre-revamp dashboard routes, kept working until the
// session-scoped routes replace them.
function createLegacyRouter(prisma) {
  const router = express.Router();

  router.get('/reviews', async (req, res) => {
    const { author } = req.query;
    if (!author) return res.json([]);
    const reviews = await prisma.review.findMany({
      where: { prAuthor: { equals: author, mode: 'insensitive' } },
      orderBy: { createdAt: 'desc' },
      include: { issues: true },
      take: 50,
    });
    return res.json(reviews);
  });

  router.get('/stats', async (req, res) => {
    const { author } = req.query;
    if (!author) {
      return res.json({ totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0 });
    }
    const reviewWhere = { prAuthor: { equals: author, mode: 'insensitive' } };
    const [totalReviews, totalIssues, critical, warning, suggestion] = await Promise.all([
      prisma.review.count({ where: reviewWhere }),
      prisma.issue.count({ where: { review: reviewWhere } }),
      prisma.issue.count({ where: { severity: 'critical', review: reviewWhere } }),
      prisma.issue.count({ where: { severity: 'warning', review: reviewWhere } }),
      prisma.issue.count({ where: { severity: 'suggestion', review: reviewWhere } }),
    ]);
    return res.json({ totalReviews, totalIssues, critical, warning, suggestion });
  });

  router.post('/users', async (req, res) => {
    const clerkId = req.clerkUserId;
    const { githubUsername, alertEmail } = req.body;
    if (!githubUsername || !alertEmail) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    const user = await prisma.user.upsert({
      where: { clerkId },
      update: { githubLogin: githubUsername, alertEmail },
      create: { clerkId, githubLogin: githubUsername, alertEmail },
    });
    return res.json({ ...user, githubUsername: user.githubLogin });
  });

  router.get('/users/:clerkId', async (req, res) => {
    if (req.params.clerkId !== req.clerkUserId) return res.status(404).json({ error: 'User not found' });
    const user = await prisma.user.findUnique({ where: { clerkId: req.params.clerkId } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json({ ...user, githubUsername: user.githubLogin });
  });

  return router;
}

module.exports = { createLegacyRouter };
