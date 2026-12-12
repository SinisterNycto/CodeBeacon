import type { CallRecord, FindingComment, Issue, RepoAccessRow, ReviewRun, ReviewStats, ReviewWithIssues, RunStatus, Store, User } from '../types.js';
import { EMPTY_STATS } from '../store.js';
import { feedbackStats as rateFeedback } from '../feedback/rate.js';
import { reviewUsage, summarizeUsage } from '../model/usage.js';
import { summarizePulls, summarizeRepos } from '../activity.js';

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
    summaryComments: Map<string, bigint>;
    modelCalls: Array<CallRecord & { runId: string }>;
    botComments: Array<FindingComment & { repoName: string; prNumber: number; syncedAt: Date }>;
  };
}

/**
 * In-memory Store with the same behaviour as store.ts. The contract tests in
 * store.test.ts run against both, so the two can't drift apart.
 */
const ACTIVE: RunStatus[] = ['queued', 'running', 'done'];
const PENDING: RunStatus[] = ['queued', 'running'];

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
        baseSha: null,
        createdAt: new Date(),
        ...review,
        id: reviewId,
        issues: (review.issues ?? []).map((issue) => ({
          id: id('issue'), reviewId, file: '', line: 0, severity: 'suggestion', message: '', fingerprint: null, ...issue,
        })),
      };
    }),
    repoAccess: repoAccess.map((row) => ({ ...row })),
    runs: [],
    summaryComments: new Map(),
    modelCalls: [],
    botComments: [],
  };

  const copyReview = (review: ReviewWithIssues): ReviewWithIssues => ({
    ...review,
    issues: review.issues.map((issue) => ({ ...issue })),
  });

  function withUsage(review: ReviewWithIssues) {
    const run = state.runs.find((r) => r.reviewId === review.id);
    const usage = run ? reviewUsage(state.modelCalls.filter((c) => c.runId === run.id), run) : null;
    return { ...copyReview(review), usage };
  }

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
      for (const review of [...state.reviews, ...state.runs]) {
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
        .map(withUsage);
    },

    async getReview(reviewId) {
      const review = state.reviews.find((r) => r.id === reviewId);
      return review ? withUsage(review) : null;
    },

    async repoActivity(repoNames) {
      return summarizeRepos(
        state.runs.filter((r) => repoNames.includes(r.repoName)),
        state.reviews.filter((r) => repoNames.includes(r.repoName)),
      );
    },

    async listPulls(repoName, limit) {
      return summarizePulls(
        state.runs.filter((r) => r.repoName === repoName),
        state.reviews.filter((r) => r.repoName === repoName),
        limit,
      );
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

    async createReview({ issues = [], ...review }) {
      const reviewId = id('review');
      const saved: ReviewWithIssues = {
        installationId: null,
        prAuthorId: null,
        commitSha: null,
        createdAt: new Date(),
        ...review,
        baseSha: review.baseSha ?? null,
        id: reviewId,
        issueCount: issues.length,
        issues: issues.map((issue) => ({ ...issue, fingerprint: issue.fingerprint ?? null, id: id('issue'), reviewId })),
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
    async admitRun(input, { dailyLimit, since, staleBefore }, enqueue) {
      const sameDelivery = state.runs.find((r) => r.deliveryId === input.deliveryId);
      if (sameDelivery) return { outcome: 'duplicate', run: { ...sameDelivery } };

      for (const run of state.runs) {
        if (staleBefore && run.installationId === input.installationId && run.status === 'running'
          && run.startedAt && run.startedAt < staleBefore) {
          Object.assign(run, { status: 'failed', error: 'abandoned', finishedAt: new Date() });
        }
      }

      const trigger = input.trigger ?? 'push';
      const samePr = (r: { repoName: string; prNumber: number }) => r.repoName === input.repoName && r.prNumber === input.prNumber;
      const sameCommit = (r: { repoName: string; prNumber: number; commitSha: string | null }) => (
        samePr(r) && r.commitSha === input.commitSha
      );
      let reusable: ReviewRun | undefined;
      if (trigger === 'comment') {
        const pending = state.runs.find((r) => samePr(r) && PENDING.includes(r.status));
        if (pending) return { outcome: 'duplicate', run: { ...pending } };
      } else {
        const active = state.runs.find((r) => sameCommit(r) && ACTIVE.includes(r.status));
        if (active) return { outcome: 'duplicate', run: { ...active } };
        reusable = state.runs
          .filter((r) => sameCommit(r) && r.trigger === 'push' && (r.status === 'failed' || r.status === 'skipped'))
          .sort((a, b) => b.queuedAt.getTime() - a.queuedAt.getTime())[0];
        if (!reusable && !state.runs.some(sameCommit)) {
          const legacy = state.reviews.find(sameCommit);
          if (legacy) {
            const run = newRun({ ...input, trigger, status: 'done', reviewId: legacy.id, finishedAt: new Date() });
            state.runs.push(run);
            return { outcome: 'duplicate', run: { ...run } };
          }
        }
      }
      const existing = reusable;

      const used = state.runs.filter((r) => (
        r.installationId === input.installationId && r.queuedAt >= since && r.status !== 'skipped'
      )).length;
      const status: RunStatus = used >= dailyLimit ? 'skipped' : 'queued';
      const fields = {
        ...input,
        trigger,
        status,
        error: status === 'skipped' ? 'daily_limit' : null,
        // A re-queued run gets a new check run; the old one is already completed.
        checkRunId: null,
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

    async completeRun(id, { verdict, summary, baseSha = null, issues }) {
      const run = findRun(id);
      if (run.status !== 'running') throw new Error(`run ${id} is ${run.status}, not running`);
      run.status = 'done';
      const review = await this.createReview({
        repoName: run.repoName,
        prNumber: run.prNumber,
        prTitle: run.prTitle,
        prAuthor: run.prAuthor,
        prAuthorId: run.prAuthorId,
        installationId: run.installationId,
        commitSha: run.commitSha,
        baseSha,
        verdict,
        summary,
        issues,
      });
      Object.assign(run, { reviewId: review.id, baseSha, error: null, finishedAt: new Date() });
      return review;
    },

    async setCheckRunId(runId, checkRunId) {
      findRun(runId).checkRunId = checkRunId;
    },

    async lastReviewedSha(repoName, prNumber, excludeRunId) {
      // Ties on finishedAt go to the run admitted later, like queuedAt in store.ts.
      const done = state.runs
        .map((r, index) => ({ r, index }))
        .filter(({ r }) => r.repoName === repoName && r.prNumber === prNumber && r.status === 'done' && r.id !== excludeRunId)
        .sort((a, b) => ((b.r.finishedAt?.getTime() ?? 0) - (a.r.finishedAt?.getTime() ?? 0)) || b.index - a.index);
      return done[0]?.r.commitSha ?? null;
    },

    async earlierFindings(repoName, prNumber) {
      return state.reviews
        .filter((r) => r.repoName === repoName && r.prNumber === prNumber)
        .flatMap((r) => r.issues.map(({ file, line, message, fingerprint }) => ({ file, line, message, fingerprint })));
    },

    async getSummaryCommentId(repoName, prNumber) {
      return state.summaryComments.get(`${repoName}#${prNumber}`) ?? null;
    },

    async setSummaryCommentId(repoName, prNumber, commentId) {
      state.summaryComments.set(`${repoName}#${prNumber}`, commentId);
    },

    async recordModelCalls(runId, calls) {
      if (calls.length === 0) return;
      findRun(runId); // the foreign key
      state.modelCalls.push(...calls.map((call) => ({ ...call, runId })));
    },

    async saveBotComments(repoName, prNumber, comments, syncedAt) {
      state.botComments = [
        ...state.botComments.filter((c) => c.repoName !== repoName || c.prNumber !== prNumber),
        ...comments.map((comment) => ({ ...comment, repoName, prNumber, syncedAt })),
      ];
    },

    async feedbackStats(repoNames) {
      return rateFeedback(state.botComments.filter((c) => repoNames.includes(c.repoName)));
    },

    async usageStats(repoNames) {
      const runs = state.runs.filter((r) => repoNames.includes(r.repoName));
      const ids = new Set(runs.map((r) => r.id));
      const calls = state.modelCalls.filter((c) => ids.has(c.runId));
      const reviews = runs.filter((r) => r.status === 'done' && calls.some((c) => c.runId === r.id)).length;
      // Every call is a group of one.
      return summarizeUsage(calls.map((c) => ({
        provider: c.provider,
        model: c.model,
        ok: c.ok,
        calls: 1,
        priced: c.costUsd === null ? 0 : 1,
        inputTokens: c.inputTokens ?? 0,
        outputTokens: c.outputTokens ?? 0,
        costUsd: c.costUsd ?? 0,
        latencyMs: c.latencyMs,
      })), reviews);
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
      trigger: 'push',
      baseSha: null,
      checkRunId: null,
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
