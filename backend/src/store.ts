import type { Prisma, PrismaClient } from '@prisma/client';
import type { QueueDb, ReviewStats, RunStatus, Store } from './types.js';

// Admission locks live in their own advisory-lock namespace (the first key),
// so they can't collide with anyone else's locks on the same database.
const ADMISSION_LOCK_NAMESPACE = 1;
const ACTIVE: RunStatus[] = ['queued', 'running', 'done'];

/** Lets pg-boss run its SQL on our open Prisma transaction. */
function queueDbFor(tx: Prisma.TransactionClient): QueueDb {
  return {
    async executeSql(text, values = []) {
      const rows = await tx.$queryRawUnsafe<any[]>(text, ...values); // any: rows are pg-boss's own
      return { rows };
    },
  };
}

export const EMPTY_STATS: Readonly<ReviewStats> = Object.freeze({
  totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0,
});

/**
 * Every database query the app makes, on Prisma. testing/fakeStore.ts is the
 * in-memory twin; store.test.ts runs one contract suite against both.
 */
export function createStore(prisma: PrismaClient): Store {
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
      const rows = await prisma.review.groupBy({
        by: ['repoName'],
        _max: { installationId: true },
      });
      return rows.map((row) => ({
        repoName: row.repoName,
        installationId: row._max.installationId ?? null,
      }));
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
      return prisma.review.findMany({
        where: { repoName: { in: names } },
        orderBy: { createdAt: 'desc' },
        include: { issues: true },
        take: limit,
      });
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

    async countReviewsSince(installationId, since) {
      return prisma.review.count({ where: { installationId, createdAt: { gte: since } } });
    },

    async findReview({ repoName, prNumber, commitSha }) {
      return prisma.review.findFirst({ where: { repoName, prNumber, commitSha } });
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

    async admitRun(input, { dailyLimit, since }, enqueue) {
      return prisma.$transaction(async (tx) => {
        // Serialise admissions per installation. Under READ COMMITTED every
        // statement after the lock sees what the previous holder committed,
        // so the duplicate checks and the count below can't race.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${ADMISSION_LOCK_NAMESPACE}::int, ${input.installationId}::int)`;

        const sameDelivery = await tx.reviewRun.findUnique({ where: { deliveryId: input.deliveryId } });
        if (sameDelivery) return { outcome: 'duplicate' as const, run: sameDelivery };

        const commit = { repoName: input.repoName, prNumber: input.prNumber, commitSha: input.commitSha };
        const existing = await tx.reviewRun.findUnique({ where: { repoName_prNumber_commitSha: commit } });
        if (existing && ACTIVE.includes(existing.status)) return { outcome: 'duplicate' as const, run: existing };
        if (!existing) {
          // Commits reviewed before runs existed have a review but no run.
          const legacy = await tx.review.findFirst({ where: commit, select: { id: true } });
          if (legacy) {
            const run = await tx.reviewRun.create({
              data: { ...input, deliveryId: input.deliveryId, status: 'done', reviewId: legacy.id, finishedAt: new Date() },
            });
            return { outcome: 'duplicate' as const, run };
          }
        }

        const used = await tx.reviewRun.count({
          where: { installationId: input.installationId, queuedAt: { gte: since }, status: { not: 'skipped' } },
        });
        const status: RunStatus = used >= dailyLimit ? 'skipped' : 'queued';
        const fields = {
          ...input,
          status,
          error: status === 'skipped' ? 'daily_limit' : null,
          queuedAt: new Date(),
          startedAt: null,
          finishedAt: status === 'skipped' ? new Date() : null,
        };
        const run = existing
          ? await tx.reviewRun.update({ where: { id: existing.id }, data: fields })
          : await tx.reviewRun.create({ data: fields });

        if (status === 'skipped') return { outcome: 'skipped' as const, run };
        await enqueue(run, queueDbFor(tx));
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

    async completeRun(id, { verdict, summary, issues }) {
      return prisma.$transaction(async (tx) => {
        const run = await tx.reviewRun.findUniqueOrThrow({ where: { id } });
        const review = await tx.review.create({
          data: {
            repoName: run.repoName,
            prNumber: run.prNumber,
            prTitle: run.prTitle,
            prAuthor: run.prAuthor,
            prAuthorId: run.prAuthorId,
            installationId: run.installationId,
            commitSha: run.commitSha,
            verdict,
            summary,
            issueCount: issues.length,
            issues: { create: issues },
          },
          include: { issues: true },
        });
        await tx.reviewRun.update({
          where: { id },
          data: { status: 'done', reviewId: review.id, error: null, finishedAt: new Date() },
        });
        return review;
      });
    },
  };
}
