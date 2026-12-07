import test from 'node:test';
import assert from 'node:assert/strict';
import { syncFeedback } from './sync.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { createFakeGithub, findingComment } from '../testing/fakeGithub.js';

const target = { installationId: 10, repoName: 'acme/api', prNumber: 7 };
const syncedAt = new Date('2026-12-07T10:00:00Z');
const now = () => syncedAt;

const reviewed = () => createFakeStore({
  reviews: [{ repoName: 'acme/api', prNumber: 7, issues: [{ file: 'src/a.ts', line: 1, severity: 'warning' }] }],
});

test('the PR\'s comments are read and stored', async () => {
  const store = reviewed();
  const { github, calls } = createFakeGithub({ findingComments: [findingComment({ thumbsUp: 1 })] });
  assert.equal(await syncFeedback({ github, store, now }, target), 1);
  assert.deepEqual(calls.feedbackReads, [['acme/api', 7]]);
  assert.deepEqual(store.state.botComments, [{ ...findingComment({ thumbsUp: 1 }), repoName: 'acme/api', prNumber: 7, syncedAt }]);
});

test('a PR we never reported a finding on is not asked about', async () => {
  const store = createFakeStore({ reviews: [{ repoName: 'acme/api', prNumber: 7, issues: [] }] });
  let asked = false;
  const { github, calls } = createFakeGithub();
  const getOctokit = github.getOctokit;
  github.getOctokit = async (id) => { asked = true; return getOctokit(id); };
  assert.equal(await syncFeedback({ github, store, now }, target), null);
  assert.equal(asked, false);
  assert.deepEqual(calls.feedbackReads, []);
});

test('when github fails the stored comments are left as they were', async () => {
  const store = reviewed();
  await store.saveBotComments('acme/api', 7, [findingComment()], syncedAt);
  const { github } = createFakeGithub({ fail: { listFindingComments: new Error('graphql: boom') } });
  await assert.rejects(syncFeedback({ github, store, now }, target), /boom/);
  assert.equal(store.state.botComments.length, 1);
});

test('a client the caller already has is reused', async () => {
  const store = reviewed();
  const { github } = createFakeGithub({ fail: { getOctokit: new Error('should not be called') } });
  assert.equal(await syncFeedback({ github, store, now }, target, { request: async () => ({ data: {} }) }), 0);
});
