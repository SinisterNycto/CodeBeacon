import type { PrismaClient } from '@prisma/client';
import { fromPrisma } from 'pg-boss';
import { feedbackStats as rateFeedback } from './feedback/rate.js';
import { reviewUsage, summarizeUsage } from './model/usage.js';
import { summarizePulls, summarizeRepos } from './activity.js';
import type { ReviewRun, ReviewStats, RunStatus, Store } from './types.js';

// Admission locks live in their own advisory-lock namespace (the first key),
// so they can't collide with anyone else's locks on the same database.
const ADMISSION_LOCK_NAMESPACE = 1;
const FEEDBACK_LOCK_NAMESPACE = 2;
const ACTIVE: RunStatus[] = ['queued', 'running', 'done'];
const PENDING: RunStatus[] = ['queued', 'running'];

export const EMPTY_STATS: Readonly<ReviewStats> = Object.freeze({
  totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0,
});

/**
 * Every database query the app makes, on Prisma. testing/fakeStore.ts is the
 * in-memory twin; store.test.ts runs one contract suite against both.
 */
export function createStore(prisma: PrismaClient): Store {
  const withUsage = { issues: true, run: { select: { startedAt: true, finishedAt: true, calls: true } } } as const;
  const activityOf = (repoNames: string[]) => {
    const where = { repoName: { in: repoNames } };
    return Promise.all([
      prisma.reviewRun.findMany({
        where,
        select: {
          repoName: true, prNumber: true, prTitle: true, prAuthor: true, status: true, error: true,
          trigger: true, commitSha: true, queuedAt: true, finishedAt: true,
        },
      }),
      prisma.review.findMany({
        where,
        select: { id: true, repoName: true, prNumber: true, prTitle: true, prAuthor: true, issueCount: true, createdAt: true },
      }),
    ]);
  };

  return {
    async syncUser({ clerkId, githubId, githubLogin }) {
      return prisma.$transaction(async (tx) => {
        // A GitHub account can only belong to one Clerk user. If it moved,
        // release it from the old row so the unique index doesn't fail.
        await tx.user.updateMany({
          where: { githubId, NOT: { clerkId } },
          data: { githubId: null },
        });
        return tx.user.upsert({
          where: { clerkId },
          update: { githubId, githubLogin },
          create: { clerkId, githubId, githubLogin },
        });
      });
    },

    async updateAlertEmail(clerkId, alertEmail) {
      return prisma.user.update({ where: { clerkId }, data: { alertEmail } });
    },

    async reviewedRepos() {
      // A repository whose runs all failed or are still queued has no review yet.
      const [reviewed, ran] = await Promise.all([
        prisma.review.groupBy({ by: ['repoName'], _max: { installationId: true } }),
        prisma.reviewRun.groupBy({ by: ['repoName'], _max: { installationId: true } }),
      ]);
      const repos = new Map<string, number | null>(reviewed.map((row) => [row.repoName, row._max.installationId]));
      for (const row of ran) repos.set(row.repoName, repos.get(row.repoName) ?? row._max.installationId);
      return [...repos].map(([repoName, installationId]) => ({ repoName, installationId }));
    },

    async setInstallationForRepo(repoName, installationId) {
      await prisma.review.updateMany({
        where: { repoName, installationId: null },
        data: { installationId },
      });
    },

    async getRepoAccess(userId) {
      return prisma.repoAccess.findMany({
        where: { userId },
        select: { repoName: true, canRead: true, checkedAt: true },
      });
    },

    async saveRepoAccess(userId, repoName, canRead, checkedAt) {
      await prisma.repoAccess.upsert({
        where: { userId_repoName: { userId, repoName } },
        update: { canRead, checkedAt },
        create: { userId, repoName, canRead, checkedAt },
      });
    },

    async listReviews({ repoNames, repo, limit = 50 }) {
      const names = repo ? repoNames.filter((name) => name === repo) : repoNames;
      if (names.length === 0) return [];
      const reviews = await prisma.review.findMany({
        where: { repoName: { in: names } },
        orderBy: { createdAt: 'desc' },
        include: withUsage,
        take: limit,
      });
      // The run itself stays here: its BigInt check run id can't go into JSON.
      return reviews.map(({ run, ...review }) => ({ ...review, usage: run ? reviewUsage(run.calls, run) : null }));
    },

    async getReview(id) {
      const found = await prisma.review.findUnique({ where: { id }, include: withUsage });
      if (!found) return null;
      const { run, ...review } = found;
      return { ...review, usage: run ? reviewUsage(run.calls, run) : null };
    },

    async repoActivity(repoNames) {
      return summarizeRepos(...await activityOf(repoNames));
    },

    async listPulls(repoName, limit) {
      return summarizePulls(...await activityOf([repoName]), limit);
    },

    async reviewStats(repoNames) {
      if (repoNames.length === 0) return { ...EMPTY_STATS };
      const where = { repoName: { in: repoNames } };
      const [totalReviews, bySeverity] = await Promise.all([
        prisma.review.count({ where }),
        prisma.issue.groupBy({ by: ['severity'], where: { review: where }, _count: { _all: true } }),
      ]);
      const stats: ReviewStats = { ...EMPTY_STATS, totalReviews };
      for (const row of bySeverity) {
        stats.totalIssues += row._count._all;
        if (row.severity === 'critical' || row.severity === 'warning' || row.severity === 'suggestion') {
          stats[row.severity] += row._count._all;
        }
      }
      return stats;
    },

    async createReview({ issues = [], ...review }) {
      return prisma.review.create({
        data: {
          ...review,
          issueCount: issues.length,
          issues: { create: issues },
        },
        include: { issues: true },
      });
    },

    async alertRecipients(githubId) {
      const users = await prisma.user.findMany({
        where: { githubId, alertEmail: { not: null } },
        select: { alertEmail: true },
      });
      return [...new Set(users.map((user) => user.alertEmail).filter((email): email is string => Boolean(email)))];
    },

    async admitRun(input, { dailyLimit, since, staleBefore }, enqueue) {
      return prisma.$transaction(async (tx) => {
        // Serialise admissions per installation. Under READ COMMITTED every
        // statement after the lock sees what the previous holder committed,
        // so the duplicate checks and the count below can't race.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${ADMISSION_LOCK_NAMESPACE}::int, ${input.installationId}::int)`;

        const sameDelivery = await tx.reviewRun.findUnique({ where: { deliveryId: input.deliveryId } });
        if (sameDelivery) return { outcome: 'duplicate' as const, run: sameDelivery };

        // A process killed on every attempt leaves its run `running` with no
        // job behind it, which the checks below would treat as active for ever.
        if (staleBefore) {
          await tx.reviewRun.updateMany({
            where: { installationId: input.installationId, status: 'running', startedAt: { lt: staleBefore } },
            data: { status: 'failed', error: 'abandoned', finishedAt: new Date() },
          });
        }

        const trigger = input.trigger ?? 'push';
        const commit = { repoName: input.repoName, prNumber: input.prNumber, commitSha: input.commitSha };
        let reusable: ReviewRun | null = null;
        if (trigger === 'comment') {
          // Asked for by a person: review again even if this commit was
          // reviewed, unless a run for the PR is already on its way.
          const pending = await tx.reviewRun.findFirst({
            where: { repoName: input.repoName, prNumber: input.prNumber, status: { in: PENDING } },
          });
          if (pending) return { outcome: 'duplicate' as const, run: pending };
        } else {
          const active = await tx.reviewRun.findFirst({ where: { ...commit, status: { in: ACTIVE } } });
          if (active) return { outcome: 'duplicate' as const, run: active };
          reusable = await tx.reviewRun.findFirst({
            where: { ...commit, trigger: 'push', status: { in: ['failed', 'skipped'] } },
            orderBy: { queuedAt: 'desc' },
          });
          if (!reusable && !(await tx.reviewRun.findFirst({ where: commit, select: { id: true } }))) {
            // Commits reviewed before runs existed have a review but no run.
            const legacy = await tx.review.findFirst({ where: commit, select: { id: true } });
            if (legacy) {
              const run = await tx.reviewRun.create({
                data: { ...input, trigger, status: 'done', reviewId: legacy.id, finishedAt: new Date() },
              });
              return { outcome: 'duplicate' as const, run };
            }
          }
        }

        const used = await tx.reviewRun.count({
          where: { installationId: input.installationId, queuedAt: { gte: since }, status: { not: 'skipped' } },
        });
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
        const run = reusable
          ? await tx.reviewRun.update({ where: { id: reusable.id }, data: fields })
          : await tx.reviewRun.create({ data: fields });

        if (status === 'skipped') return { outcome: 'skipped' as const, run };
        // pg-boss's Prisma adapter runs the job insert on this transaction.
        await enqueue(run, fromPrisma(tx));
        return { outcome: 'queued' as const, run };
      });
    },

    async getRun(id) {
      return prisma.reviewRun.findUnique({ where: { id } });
    },

    async startRun(id) {
      const { count } = await prisma.reviewRun.updateMany({
        where: { id, status: { in: ['queued', 'running'] } },
        data: { status: 'running', attempts: { increment: 1 }, startedAt: new Date() },
      });
      return count ? prisma.reviewRun.findUnique({ where: { id } }) : null;
    },

    async requeueRun(id, error) {
      await prisma.reviewRun.update({ where: { id }, data: { status: 'queued', error } });
    },

    async failRun(id, error) {
      await prisma.reviewRun.update({ where: { id }, data: { status: 'failed', error, finishedAt: new Date() } });
    },

    async skipRun(id, reason) {
      await prisma.reviewRun.update({ where: { id }, data: { status: 'skipped', error: reason, finishedAt: new Date() } });
    },

    async completeRun(id, { verdict, summary, baseSha = null, issues }) {
      return prisma.$transaction(async (tx) => {
        const run = await tx.reviewRun.findUniqueOrThrow({ where: { id } });
        if (run.status !== 'running') throw new Error(`run ${id} is ${run.status}, not running`);
        const review = await tx.review.create({
          data: {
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
            issueCount: issues.length,
            issues: { create: issues },
          },
          include: { issues: true },
        });
        // Guarded on status, so two workers finishing the same run can't both
        // save: the loser's transaction rolls back with its review.
        const { count } = await tx.reviewRun.updateMany({
          where: { id, status: 'running' },
          data: { status: 'done', reviewId: review.id, baseSha, error: null, finishedAt: new Date() },
        });
        if (count !== 1) throw new Error(`run ${id} was finished by someone else`);
        return review;
      });
    },

    async setCheckRunId(runId, checkRunId) {
      await prisma.reviewRun.update({ where: { id: runId }, data: { checkRunId } });
    },

    async lastReviewedSha(repoName, prNumber, excludeRunId) {
      const run = await prisma.reviewRun.findFirst({
        where: { repoName, prNumber, status: 'done', NOT: { id: excludeRunId } },
        orderBy: [{ finishedAt: 'desc' }, { queuedAt: 'desc' }],
        select: { commitSha: true },
      });
      return run?.commitSha ?? null;
    },

    async earlierFindings(repoName, prNumber) {
      return prisma.issue.findMany({
        where: { review: { repoName, prNumber } },
        select: { file: true, line: true, message: true, fingerprint: true },
      });
    },

    async getSummaryCommentId(repoName, prNumber) {
      const pr = await prisma.pullRequest.findUnique({ where: { repoName_prNumber: { repoName, prNumber } } });
      return pr?.summaryCommentId ?? null;
    },

    async setSummaryCommentId(repoName, prNumber, summaryCommentId) {
      await prisma.pullRequest.upsert({
        where: { repoName_prNumber: { repoName, prNumber } },
        update: { summaryCommentId },
        create: { repoName, prNumber, summaryCommentId },
      });
    },

    async recordModelCalls(runId, calls) {
      if (calls.length === 0) return;
      await prisma.modelCall.createMany({ data: calls.map((call) => ({ ...call, runId })) });
    },

    async saveBotComments(repoName, prNumber, comments, syncedAt) {
      await prisma.$transaction(async (tx) => {
        // Two syncs of one PR at once would both insert the same comment ids.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${FEEDBACK_LOCK_NAMESPACE}::int, hashtext(${`${repoName}#${prNumber}`}))`;
        await tx.botComment.deleteMany({ where: { repoName, prNumber } });
        await tx.botComment.createMany({ data: comments.map((comment) => ({ ...comment, repoName, prNumber, syncedAt })) });
      });
    },

    async feedbackStats(repoNames) {
      return rateFeedback(await prisma.botComment.findMany({
        where: { repoName: { in: repoNames } },
        select: { thumbsUp: true, thumbsDown: true, resolved: true },
      }));
    },

    async usageStats(repoNames) {
      if (repoNames.length === 0) return summarizeUsage([], 0);
      const run = { repoName: { in: repoNames } };
      const [reviews, groups] = await Promise.all([
        prisma.reviewRun.count({ where: { ...run, status: 'done', calls: { some: {} } } }),
        prisma.modelCall.groupBy({
          by: ['provider', 'model', 'ok'],
          where: { run },
          _count: { _all: true, costUsd: true },
          _sum: { inputTokens: true, outputTokens: true, costUsd: true, latencyMs: true },
        }),
      ]);
      return summarizeUsage(groups.map(({ provider, model, ok, _count, _sum }) => ({
        provider,
        model,
        ok,
        calls: _count._all,
        priced: _count.costUsd,
        inputTokens: _sum.inputTokens ?? 0,
        outputTokens: _sum.outputTokens ?? 0,
        costUsd: _sum.costUsd ?? 0,
        latencyMs: _sum.latencyMs ?? 0,
      })), reviews);
    },
  };
}
