const { EMPTY_STATS } = require('../store');

/**
 * In-memory Store with the same behaviour as store.js. The contract tests in
 * store.test.js run against both, so the two can't drift apart.
 */
function createFakeStore({ users = [], reviews = [], repoAccess = [] } = {}) {
  const state = {
    users: users.map((user) => ({ alertEmail: null, githubId: null, githubLogin: null, ...user })),
    reviews: reviews.map((review) => ({
      installationId: null,
      prAuthorId: null,
      commitSha: null,
      createdAt: new Date(),
      issues: [],
      ...review,
    })),
    repoAccess: repoAccess.map((row) => ({ ...row })),
  };
  let nextId = 1;
  const id = (prefix) => `${prefix}_${nextId++}`;

  return {
    state,

    async syncUser({ clerkId, githubId, githubLogin }) {
      for (const user of state.users) {
        if (user.githubId === githubId && user.clerkId !== clerkId) user.githubId = null;
      }
      let user = state.users.find((u) => u.clerkId === clerkId);
      if (!user) {
        user = { id: id('user'), clerkId, alertEmail: null };
        state.users.push(user);
      }
      Object.assign(user, { githubId, githubLogin });
      return { ...user };
    },

    async updateAlertEmail(clerkId, alertEmail) {
      const user = state.users.find((u) => u.clerkId === clerkId);
      if (!user) throw new Error(`No user ${clerkId}`);
      user.alertEmail = alertEmail;
      return { ...user };
    },

    async reviewedRepos() {
      const repos = new Map();
      for (const review of state.reviews) {
        const current = repos.get(review.repoName) ?? null;
        const installationId = review.installationId ?? null;
        if (installationId === null) repos.set(review.repoName, current);
        else repos.set(review.repoName, current === null ? installationId : Math.max(current, installationId));
      }
      return [...repos].map(([repoName, installationId]) => ({ repoName, installationId }));
    },

    async setInstallationForRepo(repoName, installationId) {
      for (const review of state.reviews) {
        if (review.repoName === repoName && review.installationId === null) review.installationId = installationId;
      }
    },

    async getRepoAccess(userId) {
      return state.repoAccess
        .filter((row) => row.userId === userId)
        .map(({ repoName, canRead, checkedAt }) => ({ repoName, canRead, checkedAt }));
    },

    async saveRepoAccess(userId, repoName, canRead, checkedAt) {
      const row = state.repoAccess.find((r) => r.userId === userId && r.repoName === repoName);
      if (row) Object.assign(row, { canRead, checkedAt });
      else state.repoAccess.push({ userId, repoName, canRead, checkedAt });
    },

    async listReviews({ repoNames, repo, limit = 50 }) {
      const names = repo ? repoNames.filter((name) => name === repo) : repoNames;
      return state.reviews
        .filter((review) => names.includes(review.repoName))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((review) => ({ ...review, issues: review.issues.map((issue) => ({ ...issue })) }));
    },

    async reviewStats(repoNames) {
      const stats = { ...EMPTY_STATS };
      for (const review of state.reviews) {
        if (!repoNames.includes(review.repoName)) continue;
        stats.totalReviews += 1;
        for (const issue of review.issues) {
          stats.totalIssues += 1;
          if (issue.severity in stats) stats[issue.severity] += 1;
        }
      }
      return stats;
    },

    async countReviewsSince(installationId, since) {
      return state.reviews.filter((r) => r.installationId === installationId && r.createdAt >= since).length;
    },

    async findReview({ repoName, prNumber, commitSha }) {
      const review = state.reviews.find(
        (r) => r.repoName === repoName && r.prNumber === prNumber && r.commitSha === commitSha
      );
      return review ? { ...review } : null;
    },

    async createReview({ issues = [], ...review }) {
      const duplicate = review.commitSha !== null && review.commitSha !== undefined && state.reviews.some(
        (r) => r.repoName === review.repoName && r.prNumber === review.prNumber && r.commitSha === review.commitSha
      );
      if (duplicate) {
        const error = new Error('Unique constraint failed');
        error.code = 'P2002';
        throw error;
      }
      const reviewId = id('review');
      const saved = {
        installationId: null,
        prAuthorId: null,
        commitSha: null,
        createdAt: new Date(),
        ...review,
        id: reviewId,
        issueCount: issues.length,
        issues: issues.map((issue) => ({ ...issue, id: id('issue'), reviewId })),
      };
      state.reviews.push(saved);
      return { ...saved };
    },

    async alertRecipients(githubId) {
      const emails = state.users
        .filter((user) => user.githubId === githubId && user.alertEmail)
        .map((user) => user.alertEmail);
      return [...new Set(emails)];
    },
  };
}

module.exports = { createFakeStore };
