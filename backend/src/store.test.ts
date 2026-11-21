import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createFakeStore } from './testing/fakeStore.js';
import { createStore } from './store.js';
import type { NewReview, Store } from './types.js';

/**
 * Behaviour both stores must share. Always runs against the fake; runs against
 * Postgres too when TEST_DATABASE_URL points at a disposable, migrated database.
 */
function storeContract(label: string, makeStore: () => Store | Promise<Store>) {
  const review = (overrides: Partial<NewReview> = {}): NewReview => ({
    repoName: 'acme/api',
    prNumber: 1,
    prTitle: 'Add thing',
    prAuthor: 'octocat',
    prAuthorId: 1,
    installationId: 10,
    verdict: 'COMMENT',
    summary: 'Adds a thing.',
    commitSha: 'sha1',
    issues: [],
    ...overrides,
  });

  test(`${label}: syncUser creates then updates by clerk id`, async () => {
    const store = await makeStore();
    const created = await store.syncUser({ clerkId: 'c1', githubId: 1, githubLogin: 'old' });
    const updated = await store.syncUser({ clerkId: 'c1', githubId: 1, githubLogin: 'new' });
    assert.equal(updated.id, created.id);
    assert.equal(updated.githubLogin, 'new');
  });

  test(`${label}: a github account moving to another clerk user is released from the old one`, async () => {
    const store = await makeStore();
    await store.syncUser({ clerkId: 'c1', githubId: 7, githubLogin: 'same' });
    await store.updateAlertEmail('c1', 'old@example.com');
    await store.syncUser({ clerkId: 'c2', githubId: 7, githubLogin: 'same' });
    await store.updateAlertEmail('c2', 'new@example.com');
    assert.deepEqual(await store.alertRecipients(7), ['new@example.com']);
  });

  test(`${label}: alertRecipients skips users without an email`, async () => {
    const store = await makeStore();
    await store.syncUser({ clerkId: 'c1', githubId: 5, githubLogin: 'x' });
    assert.deepEqual(await store.alertRecipients(5), []);
  });

  test(`${label}: listReviews only returns the requested repos, newest first`, async () => {
    const store = await makeStore();
    await store.createReview(review({ commitSha: 'a', createdAt: new Date('2026-01-01') }));
    await store.createReview(review({ commitSha: 'b', createdAt: new Date('2026-02-01') }));
    await store.createReview(review({ repoName: 'acme/secret', commitSha: 'c' }));
    const rows = await store.listReviews({ repoNames: ['acme/api'] });
    assert.deepEqual(rows.map((r) => r.commitSha), ['b', 'a']);
  });

  test(`${label}: listReviews with a repo outside the allowed set returns nothing`, async () => {
    const store = await makeStore();
    await store.createReview(review({ repoName: 'acme/secret' }));
    assert.deepEqual(await store.listReviews({ repoNames: ['acme/api'], repo: 'acme/secret' }), []);
  });

  test(`${label}: reviewStats counts issues by severity`, async () => {
    const store = await makeStore();
    await store.createReview(review({
      issues: [
        { file: 'a.js', line: 1, severity: 'critical', message: 'x' },
        { file: 'a.js', line: 2, severity: 'suggestion', message: 'y' },
      ],
    }));
    assert.deepEqual(await store.reviewStats(['acme/api']), {
      totalReviews: 1, totalIssues: 2, critical: 1, warning: 0, suggestion: 1,
    });
    assert.deepEqual(await store.reviewStats([]), {
      totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0,
    });
  });

  test(`${label}: createReview rejects a duplicate commit with P2002`, async () => {
    const store = await makeStore();
    await store.createReview(review());
    await assert.rejects(store.createReview(review()), (error: { code?: string }) => error.code === 'P2002');
  });

  test(`${label}: reviewedRepos reports the installation, and setInstallationForRepo backfills it`, async () => {
    const store = await makeStore();
    await store.createReview(review({ installationId: null, commitSha: 'a' }));
    assert.deepEqual(await store.reviewedRepos(), [{ repoName: 'acme/api', installationId: null }]);
    await store.setInstallationForRepo('acme/api', 99);
    assert.deepEqual(await store.reviewedRepos(), [{ repoName: 'acme/api', installationId: 99 }]);
  });

  test(`${label}: countReviewsSince counts one installation inside the window`, async () => {
    const store = await makeStore();
    await store.createReview(review({ commitSha: 'old', createdAt: new Date('2020-01-01') }));
    await store.createReview(review({ commitSha: 'new' }));
    await store.createReview(review({ commitSha: 'other', installationId: 11 }));
    assert.equal(await store.countReviewsSince(10, new Date(Date.now() - 86_400_000)), 1);
  });

  test(`${label}: saveRepoAccess upserts one row per user and repo`, async () => {
    const store = await makeStore();
    const user = await store.syncUser({ clerkId: 'c1', githubId: 1, githubLogin: 'x' });
    await store.saveRepoAccess(user.id, 'acme/api', false, new Date('2026-01-01'));
    await store.saveRepoAccess(user.id, 'acme/api', true, new Date('2026-01-02'));
    const rows = await store.getRepoAccess(user.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].canRead, true);
  });
}

storeContract('fake store', () => createFakeStore());

if (process.env.TEST_DATABASE_URL) {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

  storeContract('postgres store', async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Issue", "Review", "RepoAccess", "User" CASCADE');
    return createStore(prisma);
  });

  test.after(() => prisma.$disconnect());
}
