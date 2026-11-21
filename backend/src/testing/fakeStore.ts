import type { Issue, RepoAccessRow, ReviewRun, ReviewStats, ReviewWithIssues, RunStatus, Store, User } from '../types.js';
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
    runs: ReviewRun[];
  };
}

/**
 * In-memory Store with the same behaviour as store.ts. The contract tests in
 * store.test.ts run against both, so the two can't drift apart.
 */
const ACTIVE: RunStatus[] = ['queued', 'running', 'done'];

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
    runs: [],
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

    // No awaits between the checks and the write, so each call is atomic
    // in a single-threaded event loop, like the advisory lock in store.ts.
    async admitRun(input, { dailyLimit, since }, enqueue) {
      const sameDelivery = state.runs.find((r) => r.deliveryId === input.deliveryId);
      if (sameDelivery) return { outcome: 'duplicate', run: { ...sameDelivery } };

      const sameCommit = (r: { repoName: string; prNumber: number; commitSha: string | null }) => (
        r.repoName === input.repoName && r.prNumber === input.prNumber && r.commitSha === input.commitSha
      );
      const existing = state.runs.find(sameCommit);
      if (existing && ACTIVE.includes(existing.status)) return { outcome: 'duplicate', run: { ...existing } };
      if (!existing) {
        const legacy = state.reviews.find(sameCommit);
        if (legacy) {
          const run = newRun({ ...input, status: 'done', reviewId: legacy.id, finishedAt: new Date() });
          state.runs.push(run);
          return { outcome: 'duplicate', run: { ...run } };
        }
      }

      const used = state.runs.filter((r) => (
        r.installationId === input.installationId && r.queuedAt >= since && r.status !== 'skipped'
      )).length;
      const status: RunStatus = used >= dailyLimit ? 'skipped' : 'queued';
      const fields = {
        ...input,
        status,
        error: status === 'skipped' ? 'daily_limit' : null,
        queuedAt: new Date(),
        startedAt: null,
        finishedAt: status === 'skipped' ? new Date() : null,
      };
      const before = existing ? { ...existing } : null;
      const run = existing ? Object.assign(existing, fields) : newRun(fields);
      if (!existing) state.runs.push(run);

      if (status === 'skipped') return { outcome: 'skipped', run: { ...run } };
      try {
        await enqueue({ ...run }, null);
      } catch (error) {
        // Roll back, as the real transaction would.
        if (before) Object.assign(run, before);
        else state.runs.splice(state.runs.indexOf(run), 1);
        throw error;
      }
      return { outcome: 'queued', run: { ...run } };
    },

    async getRun(id) {
      const run = state.runs.find((r) => r.id === id);
      return run ? { ...run } : null;
    },

    async startRun(id) {
      const run = state.runs.find((r) => r.id === id);
      if (!run || (run.status !== 'queued' && run.status !== 'running')) return null;
      Object.assign(run, { status: 'running', attempts: run.attempts + 1, startedAt: new Date() });
      return { ...run };
    },

    async requeueRun(id, error) {
      Object.assign(findRun(id), { status: 'queued', error });
    },

    async failRun(id, error) {
      Object.assign(findRun(id), { status: 'failed', error, finishedAt: new Date() });
    },

    async skipRun(id, reason) {
      Object.assign(findRun(id), { status: 'skipped', error: reason, finishedAt: new Date() });
    },

    async completeRun(id, { verdict, summary, issues }) {
      const run = findRun(id);
      const review = await this.createReview({
        repoName: run.repoName,
        prNumber: run.prNumber,
        prTitle: run.prTitle,
        prAuthor: run.prAuthor,
        prAuthorId: run.prAuthorId,
        installationId: run.installationId,
        commitSha: run.commitSha,
        verdict,
        summary,
        issues,
      });
      Object.assign(run, { status: 'done', reviewId: review.id, error: null, finishedAt: new Date() });
      return review;
    },
  };

  function findRun(runId: string): ReviewRun {
    const run = state.runs.find((r) => r.id === runId);
    if (!run) throw new Error(`No run ${runId}`);
    return run;
  }

  function newRun(fields: Partial<ReviewRun> & Pick<ReviewRun, 'installationId' | 'repoName' | 'prNumber' | 'prTitle' | 'prAuthor' | 'commitSha'>): ReviewRun {
    return {
      id: id('run'),
      deliveryId: null,
      prAuthorId: null,
      status: 'queued',
      attempts: 0,
      error: null,
      queuedAt: new Date(),
      startedAt: null,
      finishedAt: null,
      reviewId: null,
      ...fields,
    };
  }
}
