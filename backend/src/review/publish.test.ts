import test from 'node:test';
import assert from 'node:assert/strict';
import { publishReview, type PublishGithub } from './publish.js';
import { DEFAULT_REPO_CONFIG } from './repoConfig.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { fakeOctokit } from '../testing/fakeOctokit.js';
import { listFindingComments } from '../github.js';
import { FINDING_MARKER } from './summary.js';
import { silentLogger } from '../testing/logger.js';
import type { Finding } from './engine.js';
import type { EngineResult } from './engine.js';

const finding = (over: Partial<Finding> = {}): Finding => ({
  file: 'src/a.ts', line: 3, severity: 'warning', message: 'm', fingerprint: 'f', ...over,
});

function fakeGithub({ inline = 'posted' as 'posted' | 'already_posted' | 'none' | 'rejected' } = {}) {
  const calls = {
    inline: [] as Array<{ runId: string; comments: Array<{ path: string; line: number; body: string }> }>,
    finish: [] as Array<{ id: bigint; conclusion: string; annotations: number }>,
    summary: [] as Array<{ body: string; knownId: bigint | null }>,
  };
  const github: PublishGithub = {
    async postInlineReview(octokit, owner, repo, n, { runId, comments }) {
      calls.inline.push({ runId, comments });
      return comments.length ? inline : 'none';
    },
    async finishCheckRun(octokit, owner, repo, id, { conclusion, output }) {
      calls.finish.push({ id, conclusion, annotations: output.annotations.length });
      return 'finished';
    },
    async upsertSummaryComment(octokit, owner, repo, n, body, knownId) {
      calls.summary.push({ body, knownId });
      return 777n;
    },
  };
  return { github, calls };
}

const result = (issues: Finding[]): EngineResult => ({
  fileSummaries: [{ filename: 'src/a.ts', summary: 'x' }], issues, repeats: 0, belowThreshold: 0, failedFiles: [], rejected: [],
});

const run = { id: 'run_1', repoName: 'acme/api', prNumber: 7, commitSha: 'head', trigger: 'push' as const, checkRunId: 42n };

function args(issues: Finding[], over: Record<string, unknown> = {}) {
  return {
    run,
    octokit: { request: async () => ({ data: {} }) },
    baseSha: null,
    result: result(issues),
    selection: { review: [], skipped: [], overCap: [] },
    maxFiles: 25,
    repoConfig: DEFAULT_REPO_CONFIG,
    configWarnings: [],
    lineMap: new Map([['src/a.ts', new Set([3])]]),
    ...over,
  };
}

test('commentable findings go inline, the rest are annotated and listed in the summary', async () => {
  const { github, calls } = fakeGithub();
  const store = createFakeStore();
  const inline = finding();
  const offDiff = finding({ line: 99, message: 'off the diff' });
  const out = await publishReview({ github, store, logger: silentLogger }, args([inline, offDiff]));
  assert.equal(calls.inline[0].runId, 'run_1');
  assert.deepEqual(calls.inline[0].comments.map((c) => c.line), [3]);
  assert.match(calls.inline[0].comments[0].body, /\*\*\[WARNING\]\*\* m/);
  assert.deepEqual(calls.finish, [{ id: 42n, conclusion: 'neutral', annotations: 1 }]);
  assert.match(calls.summary[0].body, /off the diff/);
  assert.equal(out.inline, 1);
  assert.equal(await store.getSummaryCommentId('acme/api', 7), 777n);
});

test('with inline comments off everything is annotated and no review is posted', async () => {
  const { github, calls } = fakeGithub();
  await publishReview({ github, store: createFakeStore(), logger: silentLogger }, args([finding(), finding({ line: 99 })], {
    repoConfig: { ...DEFAULT_REPO_CONFIG, inlineComments: false },
  }));
  assert.equal(calls.inline[0].comments.length, 0);
  assert.equal(calls.finish[0].annotations, 2);
});

test('an inline review github rejects falls back to annotations and the summary', async () => {
  const { github, calls } = fakeGithub({ inline: 'rejected' });
  const out = await publishReview({ github, store: createFakeStore(), logger: silentLogger }, args([finding()]));
  assert.equal(calls.finish[0].annotations, 1);
  assert.match(calls.summary[0].body, /\*\*\[WARNING\]\*\* `src\/a\.ts:3` m/);
  assert.equal(out.inline, 0);
});

test('without a check run publishing still edits the summary, using the stored id', async () => {
  const { github, calls } = fakeGithub();
  const store = createFakeStore();
  await store.setSummaryCommentId('acme/api', 7, 5n);
  await publishReview({ github, store, logger: silentLogger }, args([], { run: { ...run, checkRunId: null } }));
  assert.equal(calls.finish.length, 0);
  assert.equal(calls.summary[0].knownId, 5n);
  assert.match(calls.summary[0].body, /No new problems found/);
});

test('every inline comment carries the marker, and reading it back finds the finding', async () => {
  const { github, calls } = fakeGithub();
  const issues = [finding({ severity: 'critical' }), finding({ message: 'ask @someone' })];
  await publishReview({ github, store: createFakeStore(), logger: silentLogger }, args(issues));
  const bodies = calls.inline[0].comments.map((c) => c.body);
  assert.ok(bodies.every((body) => body.endsWith(`\n\n${FINDING_MARKER}`)), bodies.join('|'));

  const nodes = bodies.map((body, i) => ({
    isResolved: false,
    comments: { nodes: [{ fullDatabaseId: String(i + 1), path: 'src/a.ts', line: 3, originalLine: 3, body, createdAt: '2026-12-01T00:00:00Z', author: { __typename: 'Bot' }, up: { totalCount: 0 }, down: { totalCount: 0 } }] },
  }));
  const { octokit } = fakeOctokit({
    'POST /graphql': () => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } } }),
  });
  assert.deepEqual((await listFindingComments(octokit, 'acme', 'api', 7)).map((c) => c.severity), ['critical', 'warning']);
});
