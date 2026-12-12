import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createFakeStore, type FakeStore } from './testing/fakeStore.js';
import { createStore } from './store.js';
import { findingComment } from './testing/fakeGithub.js';
import type { CallRecord } from './model/meter.js';
import type { FindingComment, NewReview, ReviewRun, RunInput, RunResult, Store } from './types.js';

/**
 * Behaviour both stores must share. Always runs against the fake; runs against
 * Postgres too when TEST_DATABASE_URL points at a disposable, migrated database.
 */
function storeContract(
  label: string,
  makeStore: () => Store | Promise<Store>,
  /** What the store holds, read around its interface. */
  saved: {
    /** The model calls stored for a run, successful ones first. */
    calls: (store: Store, runId: string) => Promise<CallRecord[]>;
    /** The comments stored for a PR, by id. */
    comments: (store: Store, repoName: string, prNumber: number) => Promise<FindingComment[]>;
  },
) {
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

  test(`${label}: a commit can be reviewed twice (a requested re-review)`, async () => {
    const store = await makeStore();
    await store.createReview(review());
    await store.createReview(review());
    assert.equal((await store.listReviews({ repoNames: ['acme/api'] })).length, 2);
  });

  test(`${label}: reviewedRepos reports the installation, and setInstallationForRepo backfills it`, async () => {
    const store = await makeStore();
    await store.createReview(review({ installationId: null, commitSha: 'a' }));
    assert.deepEqual(await store.reviewedRepos(), [{ repoName: 'acme/api', installationId: null }]);
    await store.setInstallationForRepo('acme/api', 99);
    assert.deepEqual(await store.reviewedRepos(), [{ repoName: 'acme/api', installationId: 99 }]);
  });

  test(`${label}: a repository with only runs is listed and summarised`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput({ repoName: 'acme/new' }), { dailyLimit: 5, since: new Date(0) }, async () => {});
    await store.startRun(run.id);
    await store.failRun(run.id, 'secret detail');
    assert.deepEqual(await store.reviewedRepos(), [{ repoName: 'acme/new', installationId: 10 }]);
    const [repo] = await store.repoActivity(['acme/new']);
    assert.deepEqual([repo.repoName, repo.pullRequests, repo.reviews], ['acme/new', 1, 0]);
    const [pull] = await store.listPulls('acme/new');
    assert.deepEqual([pull.run?.status, pull.run?.reason, pull.latestReviewId], ['failed', 'error', null]);
    assert.deepEqual(await store.repoActivity([]), []);
  });

  test(`${label}: listPulls includes reviews saved before runs existed`, async () => {
    const store = await makeStore();
    const saved = await store.createReview(review({ prNumber: 4 }));
    await store.createReview(review({ repoName: 'acme/other', prNumber: 5 }));
    const pulls = await store.listPulls('acme/api');
    assert.deepEqual(pulls.map((p) => [p.prNumber, p.latestReviewId, p.run]), [[4, saved.id, null]]);
  });

  test(`${label}: getReview returns one review with its issues, or null`, async () => {
    const store = await makeStore();
    const saved = await store.createReview(review({ issues: [{ file: 'a.js', line: 1, severity: 'warning', message: 'x' }] }));
    const found = await store.getReview(saved.id);
    assert.equal(found?.issues.length, 1);
    assert.equal(found?.usage, null);
    assert.equal(await store.getReview('missing'), null);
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

  // --- review runs ---

  const runInput = (overrides: Partial<RunInput> = {}): RunInput => ({
    deliveryId: 'd1',
    installationId: 10,
    repoName: 'acme/api',
    prNumber: 1,
    prTitle: 'Add thing',
    prAuthor: 'octocat',
    prAuthorId: 1,
    commitSha: 'sha1',
    ...overrides,
  });
  const window = () => ({ dailyLimit: 2, since: new Date(Date.now() - 86_400_000) });
  const recorder = () => {
    const calls: string[] = [];
    return { calls, enqueue: async (run: ReviewRun) => { calls.push(run.id); } };
  };

  test(`${label}: first delivery is queued and enqueued once`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const result = await store.admitRun(runInput(), window(), enqueue);
    assert.equal(result.outcome, 'queued');
    assert.equal(result.run.status, 'queued');
    assert.equal(result.run.attempts, 0);
    assert.deepEqual(calls, [result.run.id]);
  });

  test(`${label}: the same delivery id again is a duplicate and is not enqueued`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const first = await store.admitRun(runInput(), window(), enqueue);
    const again = await store.admitRun(runInput(), window(), enqueue);
    assert.equal(again.outcome, 'duplicate');
    assert.equal(again.run.id, first.run.id);
    assert.equal(calls.length, 1);
  });

  test(`${label}: a new delivery for a queued, running or done commit is a duplicate`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const { run } = await store.admitRun(runInput(), window(), enqueue);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'd2' }), window(), enqueue)).outcome, 'duplicate');
    await store.startRun(run.id);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'd3' }), window(), enqueue)).outcome, 'duplicate');
    await store.completeRun(run.id, { verdict: 'COMMENT', summary: 'ok', issues: [] });
    assert.equal((await store.admitRun(runInput({ deliveryId: 'd4' }), window(), enqueue)).outcome, 'duplicate');
    assert.equal(calls.length, 1);
  });

  test(`${label}: a commit reviewed before runs existed is a duplicate`, async () => {
    const store = await makeStore();
    await store.createReview(review({ commitSha: 'sha1' }));
    const { calls, enqueue } = recorder();
    assert.equal((await store.admitRun(runInput(), window(), enqueue)).outcome, 'duplicate');
    assert.equal(calls.length, 0);
  });

  test(`${label}: a new delivery for a failed commit re-queues the same run`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const { run } = await store.admitRun(runInput(), window(), enqueue);
    await store.startRun(run.id);
    await store.failRun(run.id, 'model exploded');
    const again = await store.admitRun(runInput({ deliveryId: 'd2' }), window(), enqueue);
    assert.equal(again.outcome, 'queued');
    assert.equal(again.run.id, run.id);
    assert.equal(again.run.deliveryId, 'd2');
    assert.equal(again.run.error, null);
    assert.deepEqual(calls, [run.id, run.id]);
  });

  test(`${label}: at the daily limit a run is skipped and not enqueued`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    await store.admitRun(runInput({ deliveryId: 'a', commitSha: 'a' }), window(), enqueue);
    await store.admitRun(runInput({ deliveryId: 'b', commitSha: 'b' }), window(), enqueue);
    const third = await store.admitRun(runInput({ deliveryId: 'c', commitSha: 'c' }), window(), enqueue);
    assert.equal(third.outcome, 'skipped');
    assert.equal(third.run.status, 'skipped');
    assert.equal(third.run.error, 'daily_limit');
    assert.equal(calls.length, 2);
  });

  test(`${label}: the limit ignores other installations and skipped runs`, async () => {
    const store = await makeStore();
    const { enqueue } = recorder();
    const always = (dailyLimit: number) => ({ dailyLimit, since: new Date(0) });
    await store.admitRun(runInput({ deliveryId: 'b', commitSha: 'b', installationId: 11 }), always(5), enqueue);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'c', commitSha: 'c' }), always(0), enqueue)).outcome, 'skipped');
    assert.equal((await store.admitRun(runInput({ deliveryId: 'd', commitSha: 'd' }), always(1), enqueue)).outcome, 'queued');
  });

  test(`${label}: the limit only counts runs queued inside the window`, async () => {
    const store = await makeStore();
    const { enqueue } = recorder();
    await store.admitRun(runInput({ deliveryId: 'a', commitSha: 'a' }), window(), enqueue);
    const later = { dailyLimit: 1, since: new Date(Date.now() + 60_000) };
    assert.equal((await store.admitRun(runInput({ deliveryId: 'e', commitSha: 'e' }), later, enqueue)).outcome, 'queued');
    const now = { dailyLimit: 1, since: new Date(Date.now() - 60_000) };
    assert.equal((await store.admitRun(runInput({ deliveryId: 'f', commitSha: 'f' }), now, enqueue)).outcome, 'skipped');
  });

  test(`${label}: a skipped commit is re-queued by a later delivery under the limit`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const skipped = await store.admitRun(runInput(), { dailyLimit: 0, since: new Date(0) }, enqueue);
    assert.equal(skipped.outcome, 'skipped');
    const again = await store.admitRun(runInput({ deliveryId: 'd2' }), window(), enqueue);
    assert.equal(again.outcome, 'queued');
    assert.equal(again.run.id, skipped.run.id);
    assert.equal(calls.length, 1);
  });

  test(`${label}: enqueue throwing leaves no run behind`, async () => {
    const store = await makeStore();
    await assert.rejects(
      store.admitRun(runInput(), window(), async () => { throw new Error('queue down'); }),
      /queue down/,
    );
    const { calls, enqueue } = recorder();
    const retry = await store.admitRun(runInput(), window(), enqueue);
    assert.equal(retry.outcome, 'queued');
    assert.equal(calls.length, 1);
  });

  test(`${label}: startRun counts attempts and refuses a finished run`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    const first = await store.startRun(run.id);
    assert.equal(first?.status, 'running');
    assert.equal(first?.attempts, 1);
    assert.ok(first?.startedAt instanceof Date);
    await store.requeueRun(run.id, 'HTTP 429');
    const queued = await store.getRun(run.id);
    assert.equal(queued?.status, 'queued');
    assert.equal(queued?.error, 'HTTP 429');
    assert.equal((await store.startRun(run.id))?.attempts, 2);
    await store.failRun(run.id, 'gave up');
    assert.equal(await store.startRun(run.id), null);
    const failed = await store.getRun(run.id);
    assert.equal(failed?.status, 'failed');
    assert.ok(failed?.finishedAt instanceof Date);
  });

  test(`${label}: a running run can be started again after a crash`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    assert.equal((await store.startRun(run.id))?.attempts, 2);
  });

  // A process killed on every attempt never runs the worker's error handling.
  const abandoned = () => ({ ...window(), staleBefore: new Date(Date.now() + 60_000) });

  test(`${label}: an abandoned running run is failed, and its commit can be queued again`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    const again = await store.admitRun(runInput({ deliveryId: 'd2' }), abandoned(), recorder().enqueue);
    assert.equal(again.outcome, 'queued');
    assert.equal(again.run.id, run.id);
  });

  test(`${label}: an abandoned running run no longer blocks a requested review`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    const asked = await store.admitRun(runInput({ deliveryId: 'd2', trigger: 'comment' }), abandoned(), recorder().enqueue);
    assert.equal(asked.outcome, 'queued');
    const old = await store.getRun(run.id);
    assert.equal(old?.status, 'failed');
    assert.equal(old?.error, 'abandoned');
    assert.ok(old?.finishedAt instanceof Date);
  });

  test(`${label}: a run that started recently is left running`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    const limit = { ...window(), staleBefore: new Date(Date.now() - 60_000) };
    assert.equal((await store.admitRun(runInput({ deliveryId: 'd2' }), limit, recorder().enqueue)).outcome, 'duplicate');
    assert.equal((await store.getRun(run.id))?.status, 'running');
  });

  test(`${label}: skipRun records the reason`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    await store.skipRun(run.id, 'empty_diff');
    const skipped = await store.getRun(run.id);
    assert.equal(skipped?.status, 'skipped');
    assert.equal(skipped?.error, 'empty_diff');
  });

  test(`${label}: completeRun saves the review from the run and links it`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await store.startRun(run.id);
    const saved = await store.completeRun(run.id, {
      verdict: 'REQUEST_CHANGES',
      summary: 'Risky.',
      issues: [{ file: 'a.js', line: 3, severity: 'critical', message: 'boom' }],
    });
    assert.equal(saved.repoName, 'acme/api');
    assert.equal(saved.prNumber, 1);
    assert.equal(saved.commitSha, 'sha1');
    assert.equal(saved.installationId, 10);
    assert.equal(saved.prAuthorId, 1);
    assert.equal(saved.issueCount, 1);
    assert.equal(saved.issues[0].message, 'boom');
    const done = await store.getRun(run.id);
    assert.equal(done?.status, 'done');
    assert.equal(done?.reviewId, saved.id);
    assert.equal(done?.error, null);
    assert.deepEqual((await store.listReviews({ repoNames: ['acme/api'] })).map((r) => r.id), [saved.id]);
  });

  // --- phase 3: triggers, incremental state, publishing ids ---

  const finish = async (store: Store, runId: string, issues: RunResult['issues'] = [], baseSha: string | null = null) => {
    await store.startRun(runId);
    return store.completeRun(runId, { verdict: 'COMMENT', summary: 'ok', baseSha, issues });
  };

  test(`${label}: runs default to the push trigger`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    assert.equal(run.trigger, 'push');
  });

  test(`${label}: a comment run on an already reviewed commit is queued as a new run`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const { run: first } = await store.admitRun(runInput(), window(), enqueue);
    await finish(store, first.id);
    const again = await store.admitRun(runInput({ deliveryId: 'c1', trigger: 'comment' }), window(), enqueue);
    assert.equal(again.outcome, 'queued');
    assert.notEqual(again.run.id, first.id);
    assert.equal(again.run.trigger, 'comment');
    assert.equal(calls.length, 2);
  });

  test(`${label}: a comment run while the PR has a queued or running run is a duplicate`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const { run } = await store.admitRun(runInput({ commitSha: 'old' }), window(), enqueue);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'c1', trigger: 'comment' }), window(), enqueue)).outcome, 'duplicate');
    await store.startRun(run.id);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'c2', trigger: 'comment' }), window(), enqueue)).outcome, 'duplicate');
    assert.equal(calls.length, 1);
  });

  test(`${label}: a push delivery for a commit with a done comment run is a duplicate`, async () => {
    const store = await makeStore();
    const { calls, enqueue } = recorder();
    const { run } = await store.admitRun(runInput({ deliveryId: 'c1', trigger: 'comment' }), window(), enqueue);
    await finish(store, run.id);
    assert.equal((await store.admitRun(runInput({ deliveryId: 'p1' }), window(), enqueue)).outcome, 'duplicate');
    assert.equal(calls.length, 1);
  });

  test(`${label}: comment runs count toward the daily limit`, async () => {
    const store = await makeStore();
    const { enqueue } = recorder();
    const limit = { dailyLimit: 1, since: new Date(0) };
    const { run } = await store.admitRun(runInput(), limit, enqueue);
    await finish(store, run.id);
    const comment = await store.admitRun(runInput({ deliveryId: 'c1', trigger: 'comment' }), limit, enqueue);
    assert.equal(comment.outcome, 'skipped');
    assert.equal(comment.run.error, 'daily_limit');
  });

  test(`${label}: lastReviewedSha is the newest done run, ignoring the current one`, async () => {
    const store = await makeStore();
    const { enqueue } = recorder();
    assert.equal(await store.lastReviewedSha('acme/api', 1, 'none'), null);
    const a = await store.admitRun(runInput({ deliveryId: 'a', commitSha: 'a' }), { dailyLimit: 9, since: new Date(0) }, enqueue);
    await finish(store, a.run.id);
    const b = await store.admitRun(runInput({ deliveryId: 'b', commitSha: 'b' }), { dailyLimit: 9, since: new Date(0) }, enqueue);
    await finish(store, b.run.id);
    const c = await store.admitRun(runInput({ deliveryId: 'c', commitSha: 'c' }), { dailyLimit: 9, since: new Date(0) }, enqueue);
    await store.startRun(c.run.id);
    await store.failRun(c.run.id, 'x');
    assert.equal(await store.lastReviewedSha('acme/api', 1, 'none'), 'b');
    assert.equal(await store.lastReviewedSha('acme/api', 1, b.run.id), 'a');
    assert.equal(await store.lastReviewedSha('acme/api', 2, 'none'), null);
  });

  test(`${label}: completeRun stores the base commit and finding fingerprints`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    const saved = await finish(store, run.id, [{ file: 'a.ts', line: 3, severity: 'warning', message: 'm', fingerprint: 'fp1' }], 'base1');
    assert.equal(saved.baseSha, 'base1');
    assert.equal(saved.issues[0].fingerprint, 'fp1');
    assert.deepEqual(await store.earlierFindings('acme/api', 1), [{ file: 'a.ts', line: 3, message: 'm', fingerprint: 'fp1' }]);
    assert.deepEqual(await store.earlierFindings('acme/api', 2), []);
  });

  test(`${label}: completeRun refuses a run that is not running`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    await assert.rejects(store.completeRun(run.id, { verdict: 'COMMENT', summary: 'ok', issues: [] }));
    await finish(store, run.id);
    await assert.rejects(store.completeRun(run.id, { verdict: 'COMMENT', summary: 'ok', issues: [] }));
    assert.equal((await store.listReviews({ repoNames: ['acme/api'] })).length, 1);
  });

  test(`${label}: the check run id is stored on the run`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    assert.equal(run.checkRunId, null);
    await store.setCheckRunId(run.id, 9_876_543_210n);
    assert.equal((await store.getRun(run.id))?.checkRunId, 9_876_543_210n);
  });

  test(`${label}: a re-queued failed run forgets its finished check run`, async () => {
    const store = await makeStore();
    const { enqueue } = recorder();
    const { run } = await store.admitRun(runInput(), window(), enqueue);
    await store.startRun(run.id);
    await store.setCheckRunId(run.id, 77n);
    await store.failRun(run.id, 'HTTP 503');
    const again = await store.admitRun(runInput({ deliveryId: 'd2' }), window(), enqueue);
    assert.equal(again.run.id, run.id);
    assert.equal(again.run.checkRunId, null);
  });

  test(`${label}: the summary comment id round-trips per pull request`, async () => {
    const store = await makeStore();
    assert.equal(await store.getSummaryCommentId('acme/api', 1), null);
    await store.setSummaryCommentId('acme/api', 1, 3_000_000_001n);
    await store.setSummaryCommentId('acme/api', 2, 5n);
    await store.setSummaryCommentId('acme/api', 1, 3_000_000_002n);
    assert.equal(await store.getSummaryCommentId('acme/api', 1), 3_000_000_002n);
    assert.equal(await store.getSummaryCommentId('acme/api', 2), 5n);
  });

  // --- phase 6: cost and feedback ---

  const call = (overrides: Partial<CallRecord> = {}): CallRecord => ({
    provider: 'groq', model: 'openai/gpt-oss-120b', purpose: 'review',
    inputTokens: 100, outputTokens: 20, latencyMs: 900, ok: true, costUsd: 0.5, ...overrides,
  });

  test(`${label}: model calls are saved with their run`, async () => {
    const store = await makeStore();
    const { run } = await store.admitRun(runInput(), window(), recorder().enqueue);
    const failed = call({ ok: false, inputTokens: null, outputTokens: null, costUsd: null });
    await store.recordModelCalls(run.id, [call(), failed]);
    await store.recordModelCalls(run.id, []);
    assert.deepEqual(await saved.calls(store, run.id), [call(), failed]);
    await assert.rejects(store.recordModelCalls('no-such-run', [call()]));
  });

  test(`${label}: saveBotComments makes the PR's rows exactly the list given`, async () => {
    const store = await makeStore();
    const first = findingComment({ id: 3_000_000_001n });
    const second = findingComment({ id: 3_000_000_002n, line: null });
    await store.saveBotComments('acme/api', 1, [first, second], new Date('2026-12-01'));
    await store.saveBotComments('acme/api', 2, [findingComment({ id: 5n })], new Date('2026-12-01'));
    await store.saveBotComments('acme/web', 1, [findingComment({ id: 6n })], new Date('2026-12-01'));

    const updated = { ...second, thumbsDown: 2, resolved: true };
    await store.saveBotComments('acme/api', 1, [updated], new Date('2026-12-02'));
    assert.deepEqual(await saved.comments(store, 'acme/api', 1), [updated]);

    await store.saveBotComments('acme/api', 1, [], new Date('2026-12-03'));
    assert.deepEqual(await saved.comments(store, 'acme/api', 1), []);
    assert.equal((await saved.comments(store, 'acme/api', 2)).length, 1);
    assert.equal((await saved.comments(store, 'acme/web', 1)).length, 1);
  });

  test(`${label}: feedbackStats covers the given repos only`, async () => {
    const store = await makeStore();
    await store.saveBotComments('acme/api', 1, [findingComment({ id: 1n, thumbsUp: 1 }), findingComment({ id: 2n, thumbsDown: 1 })], new Date());
    await store.saveBotComments('acme/api', 2, [findingComment({ id: 3n, resolved: true })], new Date());
    await store.saveBotComments('acme/secret', 1, [findingComment({ id: 4n, thumbsDown: 1 })], new Date());
    assert.deepEqual(await store.feedbackStats(['acme/api']), {
      comments: 3, accepted: 2, rejected: 1, noSignal: 0, acceptanceRate: 2 / 3, thumbsUp: 1, thumbsDown: 1, resolved: 1,
    });
    assert.equal((await store.feedbackStats([])).comments, 0);
  });

  /** A done review of acme/api and a failed run, plus a call on a repo not asked about. */
  async function spend(store: Store) {
    const limit = { dailyLimit: 9, since: new Date(0) };
    const admit = async (overrides: Partial<RunInput>) => {
      const { run } = await store.admitRun(runInput(overrides), limit, recorder().enqueue);
      await store.startRun(run.id);
      return run.id;
    };
    const done = await admit({});
    await store.setCheckRunId(done, 9_876_543_210n);
    await store.recordModelCalls(done, [
      call({ latencyMs: 100 }),
      call({ ok: false, inputTokens: null, outputTokens: null, latencyMs: 201, costUsd: null }),
      call({ provider: 'gemini', model: 'new-model', inputTokens: 7, outputTokens: 3, latencyMs: 50, costUsd: null }),
    ]);
    await store.completeRun(done, { verdict: 'COMMENT', summary: 'ok', issues: [] });
    const failed = await admit({ deliveryId: 'd2', commitSha: 'sha2' });
    await store.recordModelCalls(failed, [call({ latencyMs: 300, costUsd: 0.25 })]);
    await store.failRun(failed, 'x');
    const other = await admit({ deliveryId: 'd3', repoName: 'acme/secret' });
    await store.recordModelCalls(other, [call({ costUsd: 64 })]);
    await store.completeRun(other, { verdict: 'COMMENT', summary: 'ok', issues: [] });
  }

  test(`${label}: usageStats adds up every call of the given repos, failed runs included`, async () => {
    const store = await makeStore();
    await spend(store);
    assert.deepEqual(await store.usageStats(['acme/api']), {
      reviews: 1, calls: 4, failedCalls: 1, inputTokens: 207, outputTokens: 43, costUsd: 0.75, unpricedCalls: 1,
      byModel: [
        { provider: 'gemini', model: 'new-model', calls: 1, inputTokens: 7, outputTokens: 3, costUsd: null, avgLatencyMs: 50 },
        { provider: 'groq', model: 'openai/gpt-oss-120b', calls: 3, inputTokens: 200, outputTokens: 40, costUsd: 0.75, avgLatencyMs: 200 },
      ],
    });
    assert.deepEqual(await store.usageStats([]), {
      reviews: 0, calls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0, byModel: [],
    });
  });

  test(`${label}: listReviews gives each review its usage, ready for json`, async () => {
    const store = await makeStore();
    await spend(store);
    await store.createReview(review({ commitSha: 'before-calls', createdAt: new Date('2026-01-01') }));
    const rows = await store.listReviews({ repoNames: ['acme/api'] });
    assert.doesNotThrow(() => JSON.stringify(rows), 'no BigInt reaches the response');
    assert.equal(rows.length, 2);
    assert.equal('run' in rows[0], false);
    const { runMs, ...usage } = rows[0].usage!;
    assert.ok(typeof runMs === 'number' && runMs >= 0, `run time is ${runMs}`);
    assert.deepEqual(usage, {
      calls: 3, inputTokens: 107, outputTokens: 23, costUsd: 0.5, unpricedCalls: 1, modelMs: 351,
      models: ['new-model', 'openai/gpt-oss-120b'],
    });
    assert.equal(rows[1].usage, null);
  });
}

storeContract('fake store', () => createFakeStore(), {
  calls: async (store, runId) => (store as FakeStore).state.modelCalls
    .filter((c) => c.runId === runId)
    .sort((a, b) => Number(b.ok) - Number(a.ok))
    .map(({ runId: _, ...rest }) => rest),
  comments: async (store, repoName, prNumber) => (store as FakeStore).state.botComments
    .filter((c) => c.repoName === repoName && c.prNumber === prNumber)
    .sort((a, b) => Number(a.id - b.id))
    .map(({ repoName: _r, prNumber: _p, syncedAt: _s, ...rest }) => rest),
});

if (process.env.TEST_DATABASE_URL) {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
  const TRUNCATE = 'TRUNCATE "ReviewRun", "Issue", "Review", "RepoAccess", "User", "PullRequest", "ModelCall", "BotComment" CASCADE';

  storeContract('postgres store', async () => {
    await prisma.$executeRawUnsafe(TRUNCATE);
    return createStore(prisma);
  }, {
    calls: async (store, runId) => {
      const rows = await prisma.modelCall.findMany({ where: { runId }, orderBy: { ok: 'desc' } });
      return rows.map(({ id, runId: _, createdAt, purpose, ...rest }) => ({ ...rest, purpose: purpose as CallRecord['purpose'] }));
    },
    comments: async (store, repoName, prNumber) => {
      const rows = await prisma.botComment.findMany({ where: { repoName, prNumber }, orderBy: { id: 'asc' } });
      return rows.map(({ repoName: _r, prNumber: _p, syncedAt, severity, ...rest }) => ({ ...rest, severity: severity as FindingComment['severity'] }));
    },
  });

  // Resolving several threads at once queues several syncs of one PR.
  test('postgres store: concurrent syncs of one PR all succeed', async () => {
    await prisma.$executeRawUnsafe(TRUNCATE);
    const store = createStore(prisma);
    const comments = [findingComment({ id: 1n }), findingComment({ id: 2n })];
    await Promise.all(Array.from({ length: 5 }, () => store.saveBotComments('acme/api', 1, comments, new Date())));
    assert.equal(await prisma.botComment.count(), 2);
  });

  // Only a real database can show that admission is atomic under concurrency.
  const concurrentInput = (i: number, overrides: Partial<RunInput> = {}): RunInput => ({
    deliveryId: `d${i}`, installationId: 10, repoName: 'acme/api', prNumber: i, prTitle: 't',
    prAuthor: 'octocat', prAuthorId: 1, commitSha: `sha${i}`, ...overrides,
  });

  test('postgres store: ten concurrent admits for one installation with limit 2 -> 2 queued, 8 skipped', async () => {
    await prisma.$executeRawUnsafe(TRUNCATE);
    const store = createStore(prisma);
    const limit = { dailyLimit: 2, since: new Date(Date.now() - 86_400_000) };
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => store.admitRun(concurrentInput(i), limit, async () => {})),
    );
    const outcomes = results.map((r) => r.outcome).sort();
    assert.deepEqual(outcomes, [...Array(8).fill('skipped'), 'queued', 'queued'].sort());
  });

  test('postgres store: two concurrent deliveries for one commit -> one queued, one duplicate', async () => {
    await prisma.$executeRawUnsafe(TRUNCATE);
    const store = createStore(prisma);
    const limit = { dailyLimit: 50, since: new Date(Date.now() - 86_400_000) };
    let enqueued = 0;
    const results = await Promise.all([1, 2].map((i) => (
      store.admitRun(concurrentInput(i, { prNumber: 7, commitSha: 'same' }), limit, async () => { enqueued += 1; })
    )));
    assert.deepEqual(results.map((r) => r.outcome).sort(), ['duplicate', 'queued']);
    assert.equal(enqueued, 1);
  });

  test('postgres store: two concurrent review comments on one PR -> one queued, one duplicate', async () => {
    await prisma.$executeRawUnsafe(TRUNCATE);
    const store = createStore(prisma);
    const limit = { dailyLimit: 50, since: new Date(Date.now() - 86_400_000) };
    const results = await Promise.all([1, 2].map((i) => (
      store.admitRun(concurrentInput(i, { prNumber: 7, commitSha: 'head', trigger: 'comment' }), limit, async () => {})
    )));
    assert.deepEqual(results.map((r) => r.outcome).sort(), ['duplicate', 'queued']);
  });

  test.after(() => prisma.$disconnect());
}
