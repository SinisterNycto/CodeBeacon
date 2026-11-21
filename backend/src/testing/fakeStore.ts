import type { Issue, RepoAccessRow, ReviewStats, ReviewWithIssues, Store, User } from '../types.js';
import { EMPTY_STATS } from '../store.js';

type SeedUser = Partial<User> & { id: string; clerkId: string };
type SeedReview = Partial<Omit<ReviewWithIssues, 'issues'>> & {
  repoName: string;
  issues?: Array<Partial<Issue>>;
};
type SeedAccess = RepoAccessRow & { userId: string };

export interface FakeStore extends Store {
  state: {
    users: User[];
    reviews: ReviewWithIssues[];
    repoAccess: SeedAccess[];
  };
}

/**
 * In-memory Store with the same behaviour as store.ts. The contract tests in
 * store.test.ts run against both, so the two can't drift apart.
 */
export function createFakeStore(
  { users = [], reviews = [], repoAccess = [] }: { users?: SeedUser[]; reviews?: SeedReview[]; repoAccess?: SeedAccess[] } = {},
): FakeStore {
  let nextId = 1;
  const id = (prefix: string) => `${prefix}_${nextId++}`;

  const state: FakeStore['state'] = {
    users: users.map((user) => ({
      alertEmail: null,
      githubId: null,
      githubLogin: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...user,
    })),
    reviews: reviews.map((review) => {
      const reviewId = review.id ?? id('review');
      return {
        prNumber: 1,
        prTitle: '',
        prAuthor: '',
        verdict: 'COMMENT',
        summary: '',
        issueCount: review.issues?.length ?? 0,
        installationId: null,
        prAuthorId: null,
        commitSha: null,
        createdAt: new Date(),
        ...review,
        id: reviewId,
        issues: (review.issues ?? []).map((issue) => ({
          id: id('issue'), reviewId, file: '', line: 0, severity: 'suggestion', message: '', ...issue,
        })),
      };
    }),
    repoAccess: repoAccess.map((row) => ({ ...row })),
  };

  const copyReview = (review: ReviewWithIssues): ReviewWithIssues => ({
    ...review,
    issues: review.issues.map((issue) => ({ ...issue })),
  });

  return {
    state,

    async syncUser({ clerkId, githubId, githubLogin }) {
      for (const user of state.users) {
        if (user.githubId === githubId && user.clerkId !== clerkId) user.githubId = null;
      }
      let user = state.users.find((u) => u.clerkId === clerkId);
      if (!user) {
        user = {
          id: id('user'), clerkId, alertEmail: null, githubId: null, githubLogin: null,
          createdAt: new Date(), updatedAt: new Date(),
        };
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
      const repos = new Map<string, number | null>();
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
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(copyReview);
    },

    async reviewStats(repoNames) {
      const stats: ReviewStats = { ...EMPTY_STATS };
      for (const review of state.reviews) {
        if (!repoNames.includes(review.repoName)) continue;
        stats.totalReviews += 1;
        for (const issue of review.issues) {
          stats.totalIssues += 1;
          if (issue.severity === 'critical' || issue.severity === 'warning' || issue.severity === 'suggestion') {
            stats[issue.severity] += 1;
          }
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
      return review ? copyReview(review) : null;
    },

    async createReview({ issues = [], ...review }) {
      const duplicate = review.commitSha !== null && review.commitSha !== undefined && state.reviews.some(
        (r) => r.repoName === review.repoName && r.prNumber === review.prNumber && r.commitSha === review.commitSha
      );
      if (duplicate) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      const reviewId = id('review');
      const saved: ReviewWithIssues = {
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
      return copyReview(saved);
    },

    async alertRecipients(githubId) {
      const emails = state.users
        .filter((user) => user.githubId === githubId && user.alertEmail)
        .map((user) => user.alertEmail as string);
      return [...new Set(emails)];
    },
  };
}
