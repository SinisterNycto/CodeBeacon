import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createStore } from '../store.js';
import { createBoss, ensureQueue, QUEUE_NAME } from './boss.js';
import { createReviewQueue } from './reviewQueue.js';
import { createReviewWorker, type ReviewJobData } from './worker.js';
import { silentLogger } from '../testing/logger.js';
import { createFakeGithub } from '../testing/fakeGithub.js';
import type { RunInput, Store } from '../types.js';

/**
 * The queue against real Postgres and real pg-boss: the run row and the job
 * commit or roll back together, and a worker picks the job up. Runs only when
 * TEST_DATABASE_URL points at a disposable, migrated database.
 */
const url = process.env.TEST_DATABASE_URL;

if (url) {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const boss = createBoss({ databaseUrl: url }, silentLogger);
  const config = {
    queueRetryLimit: 1, queueRetryDelaySeconds: 1, maxReviewsPerInstallationPerDay: 50, maxFilesPerReview: 25, reviewFileConcurrency: 2, botMention: '@beacon-bot',
  };
  let store: Store;
  let delivery = 0;

  const input = (overrides: Partial<RunInput> = {}): RunInput => {
    delivery += 1;
    return {
      deliveryId: `pgboss-${Date.now()}-${delivery}`, installationId: 10, repoName: 'acme/api', prNumber: delivery,
      prTitle: 't', prAuthor: 'octocat', prAuthorId: 1, commitSha: `sha-${delivery}`, ...overrides,
    };
  };

  test.before(async () => {
    await boss.start();
    await ensureQueue(boss, config);
    await boss.deleteAllJobs(QUEUE_NAME);
    await prisma.$executeRawUnsafe('TRUNCATE "ReviewRun", "Issue", "Review", "RepoAccess", "User", "PullRequest", "ModelCall", "BotComment" CASCADE');
    store = createStore(prisma);
  });

  test.after(async () => {
    await boss.stop({ graceful: false });
    await prisma.$disconnect();
  });

  test('pg-boss: enqueue commits the run and its job together', async () => {
    const queue = createReviewQueue({ store, boss, config, logger: silentLogger });
    const { outcome, runId } = await queue.enqueue(input());
    assert.equal(outcome, 'queued');
    const jobs = await boss.findJobs<{ runId: string }>(QUEUE_NAME, { data: { runId } });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].data.runId, runId);
  });

  test('pg-boss: a feedback sync is queued with its target', async () => {
    const queue = createReviewQueue({ store, boss, config, logger: silentLogger });
    const target = { installationId: 10, repoName: 'acme/api', prNumber: 4242 };
    await queue.enqueueFeedback(target);
    const jobs = await boss.findJobs<ReviewJobData>(QUEUE_NAME, { data: { feedback: target } });
    assert.equal(jobs.length, 1);
    assert.deepEqual(jobs[0].data, { feedback: target });
  });

  test('pg-boss: a failure after the job insert rolls back the job and the run', async () => {
    const runInput = input();
    let jobId: string | null = null;
    await assert.rejects(store.admitRun(runInput, { dailyLimit: 50, since: new Date(0) }, async (run, db) => {
      jobId = await boss.send(QUEUE_NAME, { runId: run.id }, db ? { db } : {});
      assert.ok(jobId, 'the job was inserted inside the transaction');
      throw new Error('crash after insert');
    }), /crash after insert/);
    assert.ok(jobId);
    assert.equal(await boss.getJobById(QUEUE_NAME, jobId), null);
    const runs = await prisma.reviewRun.count({ where: { deliveryId: runInput.deliveryId } });
    assert.equal(runs, 0);
  });

  test('pg-boss: a worker claims the job and the run ends done', async () => {
    await boss.deleteAllJobs(QUEUE_NAME);
    const queue = createReviewQueue({ store, boss, config, logger: silentLogger });
    const runInput = input();
    const { github, calls } = createFakeGithub({ pr: { number: runInput.prNumber, headSha: runInput.commitSha } });
    const worker = createReviewWorker({
      store,
      github,
      reviewer: { async reviewFile() { return { summary: 'Fine.', issues: [] }; } },
      mailer: { async sendAlertEmail() {} },
      queue,
      config,
      logger: silentLogger,
    });
    // A slow poll: only the in-process wake-up can make this test finish in time.
    const workerId = await boss.work<ReviewJobData>(QUEUE_NAME, { pollingIntervalSeconds: 60 }, worker);
    queue.attach(workerId);
    try {
      const { runId } = await queue.enqueue(runInput);
      const deadline = Date.now() + 10_000;
      let status = 'queued';
      while (Date.now() < deadline) {
        status = (await store.getRun(runId))?.status ?? 'missing';
        if (status === 'done' || status === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(status, 'done');
      assert.equal(calls.summaries.length, 1);
      assert.equal((await store.getRun(runId))?.checkRunId, 900n);
    } finally {
      await boss.offWork(QUEUE_NAME, { id: workerId });
      queue.close();
    }
  });
}
