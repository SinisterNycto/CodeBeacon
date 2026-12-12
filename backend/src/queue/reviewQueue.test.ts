import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createReviewQueue } from './reviewQueue.js';
import { QUEUE_NAME } from './boss.js';
import { createFakeBoss } from '../testing/fakeBoss.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { silentLogger } from '../testing/logger.js';
import type { RunInput } from '../types.js';

const config = { maxReviewsPerInstallationPerDay: 1 };
const input = (overrides: Partial<RunInput> = {}): RunInput => ({
  deliveryId: 'd1', installationId: 10, repoName: 'acme/api', prNumber: 7, prTitle: 't',
  prAuthor: 'octocat', prAuthorId: 1, commitSha: 'abc', ...overrides,
});

function setup(bossOptions?: Parameters<typeof createFakeBoss>[0]) {
  const store = createFakeStore();
  const boss = createFakeBoss(bossOptions);
  const queue = createReviewQueue({ store, boss, config, logger: silentLogger });
  queue.attach('worker-1');
  return { store, boss, queue };
}

test('a queued run is sent to pg-boss with its id, then the worker is woken', async () => {
  const { boss, queue, store } = setup();
  const result = await queue.enqueue(input());
  assert.equal(result.outcome, 'queued');
  assert.equal(boss.sent[0].name, QUEUE_NAME);
  assert.deepEqual(boss.sent[0].data, { runId: result.runId });
  assert.deepEqual(boss.events, [`send:${result.runId}`, 'notify:worker-1']);
  assert.equal(store.state.runs[0].status, 'queued');
});

test('duplicate and skipped deliveries send nothing and wake nobody', async () => {
  const { boss, queue } = setup();
  await queue.enqueue(input());
  assert.equal((await queue.enqueue(input())).outcome, 'duplicate');
  assert.equal((await queue.enqueue(input({ deliveryId: 'd2', commitSha: 'other' }))).outcome, 'skipped');
  assert.equal(boss.sent.length, 1);
  assert.equal(boss.notified.length, 1);
});

test('a run still running an hour after its last start is failed at the next delivery', async () => {
  const store = createFakeStore();
  let ahead = 0;
  const queue = createReviewQueue({ store, boss: createFakeBoss(), config, logger: silentLogger, now: () => Date.now() + ahead });
  const { runId } = await queue.enqueue(input());
  await store.startRun(runId);

  ahead = 50 * 60_000;
  await queue.enqueue(input({ deliveryId: 'd2', commitSha: 'b' }));
  assert.equal(store.state.runs[0].status, 'running');

  ahead = 61 * 60_000;
  await queue.enqueue(input({ deliveryId: 'd3', commitSha: 'c' }));
  assert.equal(store.state.runs[0].status, 'failed');
});

test('pg-boss refusing the job rolls the run back', async () => {
  const { queue, store } = setup({ sendResult: null });
  await assert.rejects(queue.enqueue(input()), /not created/);
  assert.equal(store.state.runs.length, 0);
});

test('a failing send rolls the run back and propagates', async () => {
  const { queue, store, boss } = setup({ failSend: true });
  await assert.rejects(queue.enqueue(input()), /queue down/);
  assert.equal(store.state.runs.length, 0);
  assert.equal(boss.notified.length, 0);
});

test('wakeAfter wakes the worker once the delay has passed', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { boss, queue } = setup();
    queue.wakeAfter(61_000);
    mock.timers.tick(60_999);
    assert.equal(boss.notified.length, 0);
    mock.timers.tick(1);
    assert.deepEqual(boss.notified, ['worker-1']);
  } finally {
    mock.timers.reset();
  }
});

test('close cancels pending wake-ups', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { boss, queue } = setup();
    queue.wakeAfter(1000);
    queue.close();
    mock.timers.tick(5000);
    assert.equal(boss.notified.length, 0);
  } finally {
    mock.timers.reset();
  }
});

const target = { installationId: 10, repoName: 'acme/api', prNumber: 7 };

test('a feedback sync is a job on the review queue, and the worker is woken after it is sent', async () => {
  const { boss, queue, store } = setup();
  await queue.enqueueFeedback(target);
  assert.deepEqual(boss.sent.map(({ name, data }) => ({ name, data })), [{ name: QUEUE_NAME, data: { feedback: target } }]);
  assert.deepEqual(boss.events.map((e) => e.split(':')[0]), ['send', 'notify']);
  assert.equal(store.state.runs.length, 0);
});

test('a feedback job pg-boss refuses is an error and wakes nobody', async () => {
  const { boss, queue } = setup({ sendResult: null });
  await assert.rejects(queue.enqueueFeedback(target), /not created/);
  assert.equal(boss.notified.length, 0);
});
