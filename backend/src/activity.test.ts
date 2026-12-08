import test from 'node:test';
import assert from 'node:assert/strict';
import { runReason, summarizePulls, summarizeRepos, type ActivityRun } from './activity.js';

const run = (over: Partial<ActivityRun> = {}): ActivityRun => ({
  repoName: 'acme/api', prNumber: 1, prTitle: 'Add thing', prAuthor: 'octocat', status: 'done', error: null,
  trigger: 'push', commitSha: 'a', queuedAt: new Date('2026-12-01T10:00:00Z'), finishedAt: new Date('2026-12-01T10:01:00Z'), ...over,
});

test('only reasons from the fixed list leave the server', () => {
  assert.equal(runReason('skipped', 'daily_limit'), 'daily_limit');
  assert.equal(runReason('skipped', 'no_reviewable_files'), 'no_reviewable_files');
  assert.equal(runReason('failed', 'connect ECONNREFUSED 10.0.0.1:5432'), 'error');
  assert.equal(runReason('queued', '429 from the model'), 'retrying');
  assert.equal(runReason('running', '429 from the model'), null);
  assert.equal(runReason('skipped', 'something new'), 'error');
  assert.equal(runReason('queued', null), null);
  assert.equal(runReason('done', null), null);
});

test('a pull request is one row, showing its newest run and newest review', () => {
  const [pull, ...rest] = summarizePulls(
    [run(), run({ status: 'failed', error: 'boom', commitSha: 'b', prTitle: 'Renamed', queuedAt: new Date('2026-12-02T10:00:00Z'), finishedAt: new Date('2026-12-02T10:01:00Z') })],
    [
      { id: 'r_old', repoName: 'acme/api', prNumber: 1, prTitle: 'Add thing', prAuthor: 'octocat', issueCount: 2, createdAt: new Date('2026-11-30T00:00:00Z') },
      { id: 'r_new', repoName: 'acme/api', prNumber: 1, prTitle: 'Add thing', prAuthor: 'octocat', issueCount: 1, createdAt: new Date('2026-12-01T10:01:00Z') },
    ],
  );
  assert.equal(rest.length, 0);
  assert.equal(pull.title, 'Renamed');
  assert.deepEqual([pull.reviews, pull.findings, pull.latestReviewId], [2, 3, 'r_new']);
  assert.deepEqual(pull.run, {
    status: 'failed', reason: 'error', trigger: 'push', commitSha: 'b',
    queuedAt: new Date('2026-12-02T10:00:00Z'), finishedAt: new Date('2026-12-02T10:01:00Z'),
  });
  assert.ok(!JSON.stringify(pull).includes('boom'));
});

test('repositories are counted by pull request and listed newest first', () => {
  const repos = summarizeRepos(
    [run(), run({ commitSha: 'b' }), run({ repoName: 'acme/web', prNumber: 9, status: 'queued', queuedAt: new Date('2026-12-05T00:00:00Z'), finishedAt: null })],
    [{ id: 'r', repoName: 'acme/api', prNumber: 2, prTitle: '', prAuthor: '', issueCount: 0, createdAt: new Date('2026-12-03T00:00:00Z') }],
  );
  assert.deepEqual(repos, [
    { repoName: 'acme/web', pullRequests: 1, reviews: 0, lastActivityAt: new Date('2026-12-05T00:00:00Z') },
    { repoName: 'acme/api', pullRequests: 2, reviews: 1, lastActivityAt: new Date('2026-12-03T00:00:00Z') },
  ]);
});
