import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGithub, finishCheckRun, getPullRequest, postInlineReview, postReviewComments, startCheckRun, upsertSummaryComment,
  type GithubAppLike,
} from './github.js';
import { SUMMARY_MARKER } from './review/summary.js';
import { fakeOctokit } from './testing/fakeOctokit.js';
import type { ReviewResult } from './types.js';
import { silentLogger } from './testing/logger.js';

type Recorded = { route?: string; params?: any; installation?: number }; // any: tests read arbitrary request params

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

function fakeApp(
  { permission, permissionError, installationId, installationError }:
  { permission?: string; permissionError?: Error; installationId?: number; installationError?: Error } = {},
) {
  const requests: Recorded[] = [];
  const octokit = {
    async request(route: string, params?: Record<string, unknown>) {
      requests.push({ route, params });
      if (permissionError) throw permissionError;
      return { data: { permission } };
    },
  };
  return {
    requests,
    async getInstallationOctokit(id: number) {
      requests.push({ installation: id });
      return octokit;
    },
    octokit: {
      async request(route: string, params?: Record<string, unknown>) {
        requests.push({ route, params });
        if (installationError) throw installationError;
        return { data: { id: installationId } };
      },
    },
  };
}

const config = { githubAppId: '1', githubPrivateKey: 'key' };
const make = (app: GithubAppLike) => createGithub(config, { app, logger: silentLogger });

test('canRead is true for any permission other than none', async () => {
  for (const permission of ['admin', 'write', 'read']) {
    assert.equal(await make(fakeApp({ permission })).canRead(1, 'acme/api', 'octocat'), true);
  }
  assert.equal(await make(fakeApp({ permission: 'none' })).canRead(1, 'acme/api', 'octocat'), false);
});

test('canRead asks about the right repo and user with the installation token', async () => {
  const app = fakeApp({ permission: 'read' });
  await make(app).canRead(42, 'acme/api', 'octocat');
  assert.deepEqual(app.requests[0], { installation: 42 });
  assert.equal(app.requests[1].route, 'GET /repos/{owner}/{repo}/collaborators/{username}/permission');
  assert.deepEqual(app.requests[1].params, { owner: 'acme', repo: 'api', username: 'octocat' });
});

test('canRead is false on 404 and rethrows other errors', async () => {
  assert.equal(await make(fakeApp({ permissionError: httpError(404) })).canRead(1, 'acme/api', 'x'), false);
  await assert.rejects(make(fakeApp({ permissionError: httpError(502) })).canRead(1, 'acme/api', 'x'), /502/);
});

test('installationIdFor returns the id, or null when the app is not installed', async () => {
  assert.equal(await make(fakeApp({ installationId: 77 })).installationIdFor('acme/api'), 77);
  assert.equal(await make(fakeApp({ installationError: httpError(404) })).installationIdFor('acme/api'), null);
  await assert.rejects(make(fakeApp({ installationError: httpError(500) })).installationIdFor('acme/api'), /500/);
});

function recordingOctokit({ failReview = false }: { failReview?: boolean } = {}) {
  const requests: Recorded[] = [];
  return {
    requests,
    async request(route: string, params?: Record<string, unknown>) {
      requests.push({ route, params });
      if (failReview && route.includes('/reviews')) throw new Error('422');
      return { data: {} };
    },
  };
}

const lineMap = new Map([['src/a.js', new Set([3])]]);

test('verdict APPROVE is posted as a COMMENT review', async () => {
  for (const verdict of ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] as const) {
    const octokit = recordingOctokit();
    await postReviewComments(octokit, 'acme', 'api', 1, 'sha', {
      verdict,
      summary: 'ok',
      issues: [{ file: 'src/a.js', line: 3, severity: 'warning', message: 'm' }],
    }, lineMap, silentLogger);
    const review = octokit.requests.find((r) => r.route?.includes('/reviews'));
    assert.equal(review?.params.event, 'COMMENT', `verdict ${verdict}`);
  }
});

test('mentions in model output are neutralised in every posted body', async () => {
  const octokit = recordingOctokit();
  await postReviewComments(octokit, 'acme', 'api', 1, 'sha', {
    verdict: 'COMMENT',
    summary: 'cc @octocat',
    issues: [
      { file: 'src/a.js', line: 3, severity: 'warning', message: 'ask @maintainer' },
      { file: 'src/a.js', line: 99, severity: 'warning', message: 'and @team/x' },
    ],
  }, lineMap, silentLogger);
  const bodies = octokit.requests.flatMap((r) => [r.params.body, ...(r.params.comments ?? []).map((c: { body: string }) => c.body)]).filter(Boolean);
  const all = bodies.join('\n');
  assert.ok(!/@(octocat|maintainer|team)/.test(all), all);
  assert.ok(all.includes('@​octocat'));
});

test('fallback comment after a failed review post is neutralised too', async () => {
  const octokit = recordingOctokit({ failReview: true });
  await postReviewComments(octokit, 'acme', 'api', 1, 'sha', {
    verdict: 'COMMENT',
    summary: '',
    issues: [{ file: 'src/a.js', line: 3, severity: 'warning', message: 'hi @octocat' }],
  }, lineMap, silentLogger);
  const fallback = octokit.requests.at(-1)?.params.body;
  assert.ok(fallback.includes('@​octocat'));
});

test('getPullRequest maps the fields the queue needs', async () => {
  const requests: Recorded[] = [];
  const octokit = {
    async request(route: string, params?: Record<string, unknown>) {
      requests.push({ route, params });
      return { data: { number: 7, title: 'T', state: 'open', draft: true, head: { sha: 'h' }, base: { sha: 'b' }, user: { login: 'octocat', id: 1 } } };
    },
  };
  const pr = await getPullRequest(octokit, 'acme', 'api', 7);
  assert.deepEqual(pr, { number: 7, title: 'T', state: 'open', draft: true, headSha: 'h', baseSha: 'b', author: 'octocat', authorId: 1 });
  assert.equal(requests[0].route, 'GET /repos/{owner}/{repo}/pulls/{pull_number}');
});

// --- publishing ---

const CHECKS = 'POST /repos/{owner}/{repo}/check-runs';
const CHECK = '/repos/{owner}/{repo}/check-runs/{check_run_id}';
const COMMENTS = '/repos/{owner}/{repo}/issues/{issue_number}/comments';
const COMMENT = 'PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}';
const REVIEWS = '/repos/{owner}/{repo}/pulls/{pull_number}/reviews';

test('startCheckRun creates an in-progress run on the head commit and returns its id', async () => {
  const { octokit, calls } = fakeOctokit({ [CHECKS]: () => ({ id: 9_000_000_001 }) });
  assert.equal(await startCheckRun(octokit, 'acme', 'api', 'head'), 9_000_000_001n);
  assert.equal(calls[0].params.head_sha, 'head');
  assert.equal(calls[0].params.status, 'in_progress');
  assert.equal(calls[0].params.name, 'CodeBeacon review');
});

test('startCheckRun returns null without the checks permission and rethrows other errors', async () => {
  assert.equal(await startCheckRun(fakeOctokit({ [CHECKS]: () => { throw httpError(403); } }).octokit, 'a', 'b', 'h'), null);
  await assert.rejects(startCheckRun(fakeOctokit({ [CHECKS]: () => { throw httpError(502); } }).octokit, 'a', 'b', 'h'), /502/);
});

test('finishCheckRun completes the run and sends annotations 50 at a time', async () => {
  const { octokit, calls } = fakeOctokit({ [`GET ${CHECK}`]: () => ({ status: 'in_progress' }), [`PATCH ${CHECK}`]: () => ({}) });
  const annotations = Array.from({ length: 120 }, (_, i) => ({
    path: 'a.ts', start_line: i + 1, end_line: i + 1, annotation_level: 'warning' as const, title: 'WARNING', message: 'm',
  }));
  const outcome = await finishCheckRun(octokit, 'acme', 'api', 5n, { conclusion: 'neutral', output: { title: 't', summary: 's', annotations } });
  assert.equal(outcome, 'finished');
  const patches = calls.filter((c) => c.route.startsWith('PATCH'));
  assert.deepEqual(patches.map((c) => c.params.output.annotations.length), [50, 50, 20]);
  assert.equal(patches[0].params.status, 'completed');
  assert.equal(patches[0].params.conclusion, 'neutral');
  assert.equal(patches[0].params.check_run_id, '5');
});

test('finishCheckRun leaves an already completed run alone, so a retry adds no duplicate annotations', async () => {
  const { octokit, routes } = fakeOctokit({ [`GET ${CHECK}`]: () => ({ status: 'completed' }) });
  assert.equal(await finishCheckRun(octokit, 'a', 'b', 5n, { conclusion: 'success', output: { title: 't', summary: 's', annotations: [] } }), 'already_finished');
  assert.deepEqual(routes(), [`GET ${CHECK}`]);
});

test('upsertSummaryComment edits the known comment', async () => {
  const { octokit, calls } = fakeOctokit({ [COMMENT]: () => ({}) });
  assert.equal(await upsertSummaryComment(octokit, 'acme', 'api', 7, 'body @octocat', 11n), 11n);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.comment_id, '11');
  assert.ok(!calls[0].params.body.includes('@octocat'));
});

test('upsertSummaryComment finds a lost or deleted comment by its marker before creating one', async () => {
  let patched = 0;
  const found = fakeOctokit({
    [COMMENT]: (p) => { patched += 1; if (p.comment_id === '11') throw httpError(404); return {}; },
    [`GET ${COMMENTS}`]: () => [
      { id: 20, body: `${SUMMARY_MARKER}\nold`, user: { type: 'User' } },
      { id: 21, body: `${SUMMARY_MARKER}\nold`, user: { type: 'Bot' } },
    ],
  });
  assert.equal(await upsertSummaryComment(found.octokit, 'acme', 'api', 7, 'new', 11n), 21n);
  assert.equal(patched, 2);

  const none = fakeOctokit({ [`GET ${COMMENTS}`]: () => [], [`POST ${COMMENTS}`]: () => ({ id: 30 }) });
  assert.equal(await upsertSummaryComment(none.octokit, 'acme', 'api', 7, 'new', null), 30n);
  assert.deepEqual(none.routes(), [`GET ${COMMENTS}`, `POST ${COMMENTS}`]);
});

test('postInlineReview posts one COMMENT review carrying the run marker', async () => {
  const { octokit, calls } = fakeOctokit({ [`GET ${REVIEWS}`]: () => [], [`POST ${REVIEWS}`]: () => ({}) });
  const comments = [{ path: 'a.ts', line: 3, body: 'hi @octocat' }];
  assert.equal(await postInlineReview(octokit, 'acme', 'api', 7, { commitId: 'head', runId: 'run_1', comments }), 'posted');
  const post = calls.find((c) => c.route === `POST ${REVIEWS}`);
  assert.equal(post?.params.event, 'COMMENT');
  assert.equal(post?.params.commit_id, 'head');
  assert.match(post?.params.body, /<!-- codebeacon:run:run_1 -->/);
  assert.ok(!post?.params.comments[0].body.includes('@octocat'));
});

test('postInlineReview does not post twice for the same run', async () => {
  const { octokit, routes } = fakeOctokit({ [`GET ${REVIEWS}`]: () => [{ body: 'x <!-- codebeacon:run:run_1 -->' }] });
  assert.equal(await postInlineReview(octokit, 'a', 'b', 7, { commitId: 'h', runId: 'run_1', comments: [{ path: 'a.ts', line: 1, body: 'x' }] }), 'already_posted');
  assert.deepEqual(routes(), [`GET ${REVIEWS}`]);
});

test('postInlineReview: nothing to post -> none; github rejecting the lines (422) -> rejected', async () => {
  assert.equal(await postInlineReview(fakeOctokit().octokit, 'a', 'b', 7, { commitId: 'h', runId: 'r', comments: [] }), 'none');
  const rejecting = fakeOctokit({ [`GET ${REVIEWS}`]: () => [], [`POST ${REVIEWS}`]: () => { throw httpError(422); } });
  assert.equal(await postInlineReview(rejecting.octokit, 'a', 'b', 7, { commitId: 'h', runId: 'r', comments: [{ path: 'a.ts', line: 1, body: 'x' }] }), 'rejected');
  const failing = fakeOctokit({ [`GET ${REVIEWS}`]: () => [], [`POST ${REVIEWS}`]: () => { throw httpError(502); } });
  await assert.rejects(postInlineReview(failing.octokit, 'a', 'b', 7, { commitId: 'h', runId: 'r', comments: [{ path: 'a.ts', line: 1, body: 'x' }] }), /502/);
});
