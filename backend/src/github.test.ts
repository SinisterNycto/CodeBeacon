import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareCommits, createGithub, finishCheckRun, getFileContent, getPullRequest, getRepoConfigText, listFindingComments, listPullRequestFiles,
  postInlineReview, runMarker, startCheckRun, upsertSummaryComment, type GithubAppLike,
} from './github.js';
import { FINDING_MARKER, SUMMARY_MARKER } from './review/summary.js';
import { fakeOctokit } from './testing/fakeOctokit.js';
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

test('compareCommits returns the files, reports truncation and maps 404 to null', async () => {
  const route = 'GET /repos/{owner}/{repo}/compare/{basehead}';
  const { octokit, calls } = fakeOctokit({ [route]: () => ({ status: 'ahead', files: [{ filename: 'a.ts', status: 'modified', patch: 'p', additions: 1, deletions: 0 }] }) });
  assert.deepEqual(await compareCommits(octokit, 'acme', 'api', 'old', 'new'), {
    status: 'ahead', truncated: false, files: [{ filename: 'a.ts', status: 'modified', patch: 'p', additions: 1, deletions: 0 }],
  });
  assert.equal(calls[0].params.basehead, 'old...new');
  const many = fakeOctokit({ [route]: () => ({ status: 'ahead', files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })) }) });
  assert.equal((await compareCommits(many.octokit, 'a', 'b', 'x', 'y'))?.truncated, true);
  assert.equal(await compareCommits(fakeOctokit({ [route]: () => { throw httpError(404); } }).octokit, 'a', 'b', 'x', 'y'), null);
});

test('getFileContent decodes base64 and gives up on missing, forbidden, large or binary files', async () => {
  const route = 'GET /repos/{owner}/{repo}/contents/{path}';
  const file = (extra: Record<string, unknown>) => fakeOctokit({ [route]: () => ({ type: 'file', encoding: 'base64', size: 10, content: Buffer.from('const x = 1;\n').toString('base64'), ...extra }) }).octokit;
  const { octokit, calls } = fakeOctokit({ [route]: () => ({ type: 'file', encoding: 'base64', size: 10, content: Buffer.from('hi').toString('base64') }) });
  assert.equal(await getFileContent(octokit, 'acme', 'api', 'src/a.ts', 'sha1'), 'hi');
  assert.deepEqual(calls[0].params, { owner: 'acme', repo: 'api', path: 'src/a.ts', ref: 'sha1' });
  assert.equal(await getFileContent(file({}), 'a', 'b', 'p', 'r'), 'const x = 1;\n');
  assert.equal(await getFileContent(file({ size: 5_000_000, encoding: 'none', content: '' }), 'a', 'b', 'p', 'r'), null);
  assert.equal(await getFileContent(file({ content: Buffer.from([0, 1, 2]).toString('base64') }), 'a', 'b', 'p', 'r'), null);
  assert.equal(await getFileContent(file({ type: 'dir' }), 'a', 'b', 'p', 'r'), null);
  for (const status of [403, 404]) {
    assert.equal(await getFileContent(fakeOctokit({ [route]: () => { throw httpError(status); } }).octokit, 'a', 'b', 'p', 'r'), null);
  }
  await assert.rejects(getFileContent(fakeOctokit({ [route]: () => { throw httpError(502); } }).octokit, 'a', 'b', 'p', 'r'), /502/);
});

test('getRepoConfigText reads .codebeacon.yml at the given ref', async () => {
  const { octokit, calls } = fakeOctokit({ 'GET /repos/{owner}/{repo}/contents/{path}': () => ({ type: 'file', encoding: 'base64', size: 3, content: Buffer.from('x: 1').toString('base64') }) });
  assert.equal(await getRepoConfigText(octokit, 'acme', 'api', 'base1'), 'x: 1');
  assert.equal(calls[0].params.path, '.codebeacon.yml');
  assert.equal(calls[0].params.ref, 'base1');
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

const comment = (over: Record<string, unknown> = {}) => ({
  fullDatabaseId: '3000000001', path: 'src/a.ts', line: 4, originalLine: 2, body: `**[CRITICAL]** boom\n\n${FINDING_MARKER}`,
  createdAt: '2026-12-01T10:00:00Z', author: { __typename: 'Bot' }, up: { totalCount: 2 }, down: { totalCount: 1 }, ...over,
});
const thread = (first: object | null, isResolved = false) => ({ isResolved, comments: { nodes: first ? [first] : [] } });
const page = (nodes: object[], endCursor: string | null = null) => ({
  data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } } } },
});

test('listFindingComments pages through the threads and maps our comments', async () => {
  const { octokit, calls } = fakeOctokit({
    'POST /graphql': ({ variables }) => (variables.after === null
      ? page([thread(comment(), true)], 'cursor-1')
      : page([thread(comment({
        fullDatabaseId: '3000000002', line: null, body: `**[SUGGESTION]** nit\n\n${FINDING_MARKER}`, up: { totalCount: 0 }, down: { totalCount: 0 },
      }))])),
  });
  assert.deepEqual(await listFindingComments(octokit, 'acme', 'api', 7), [
    { id: 3000000001n, path: 'src/a.ts', line: 4, severity: 'critical', thumbsUp: 2, thumbsDown: 1, resolved: true, createdAt: new Date('2026-12-01T10:00:00Z') },
    // An outdated comment has no current line; the one it was made on is used.
    { id: 3000000002n, path: 'src/a.ts', line: 2, severity: 'suggestion', thumbsUp: 0, thumbsDown: 0, resolved: false, createdAt: new Date('2026-12-01T10:00:00Z') },
  ]);
  assert.deepEqual(calls.map((c) => c.params.variables), [
    { owner: 'acme', repo: 'api', number: 7, after: null },
    { owner: 'acme', repo: 'api', number: 7, after: 'cursor-1' },
  ]);
  assert.match(calls[0].params.query, /reviewThreads\(first: 100, after: \$after\)/);
  assert.match(calls[0].params.query, /fullDatabaseId/);
});

test('listFindingComments never counts a person\'s, another bot\'s or an unmarked comment', async () => {
  const { octokit } = fakeOctokit({
    'POST /graphql': () => page([
      thread(comment({ author: { __typename: 'User' } })),
      thread(comment({ author: null })),
      thread(comment({ body: '**[WARNING]** from another bot' })),
      thread(comment({ body: `quoting without a severity ${FINDING_MARKER}` })),
      thread(null),
    ]),
  });
  assert.deepEqual(await listFindingComments(octokit, 'acme', 'api', 7), []);
});

test('listFindingComments throws on graphql errors, even with partial data', async () => {
  const failing = (errors: object[], data: unknown = page([]).data) => fakeOctokit({ 'POST /graphql': () => ({ data, errors }) }).octokit;
  await assert.rejects(
    listFindingComments(failing([{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }]), 'acme', 'api', 7),
    (error: Error & { status?: number }) => /Could not resolve/.test(error.message) && error.status === undefined,
  );
  await assert.rejects(
    listFindingComments(failing([{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }], null), 'acme', 'api', 7),
    (error: Error & { status?: number }) => error.status === 429,
  );
});

test('listFindingComments throws rather than report no comments when the answer has no threads', async () => {
  const { octokit } = fakeOctokit({ 'POST /graphql': () => ({ data: { repository: { pullRequest: null } } }) });
  await assert.rejects(listFindingComments(octokit, 'acme', 'api', 7), /no review threads/);
});

// GitHub returns 100 items at most and the app's client has no paginate helper.
const pages = (...sizes: unknown[][]) => (params: { page?: number }) => sizes[(params.page ?? 1) - 1] ?? [];
const filler = <T,>(item: (i: number) => T) => Array.from({ length: 100 }, (_, i) => item(i));

test('the file list is read past the first 100 files', async () => {
  const { octokit } = fakeOctokit({
    'GET /repos/{owner}/{repo}/pulls/{pull_number}/files': pages(filler((i) => ({ filename: `f${i}.ts` })), [{ filename: 'last.ts' }]),
  });
  const files = await listPullRequestFiles(octokit, 'acme', 'api', 1);
  assert.equal(files.length, 101);
  assert.equal(files.at(-1)?.filename, 'last.ts');
});

test('an inline review posted before is found on a later page of reviews', async () => {
  const { octokit, routes } = fakeOctokit({
    'GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews': pages(filler(() => ({ body: 'lgtm' })), [{ body: runMarker('run1') }]),
  });
  const outcome = await postInlineReview(octokit, 'acme', 'api', 1, { commitId: 'abc', runId: 'run1', comments: [{ path: 'a.ts', line: 1, body: 'x' }] });
  assert.equal(outcome, 'already_posted');
  assert.ok(!routes().includes('POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews'), 'posted a second time');
});

test('the summary comment is found on a later page of comments', async () => {
  const { octokit } = fakeOctokit({
    'GET /repos/{owner}/{repo}/issues/{issue_number}/comments': pages(
      filler((i) => ({ id: i, body: 'hello', user: { type: 'User' } })),
      [{ id: 500, body: `${SUMMARY_MARKER}\nold`, user: { type: 'Bot' } }],
    ),
    'PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}': () => ({}),
  });
  assert.equal(await upsertSummaryComment(octokit, 'acme', 'api', 1, 'new', null), 500n);
});
