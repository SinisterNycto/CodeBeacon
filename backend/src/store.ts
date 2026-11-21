import type { PrismaClient } from '@prisma/client';
import type { ReviewStats, Store } from './types.js';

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
  };
}
