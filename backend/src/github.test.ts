import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithub, getPullRequest, postReviewComments, type GithubAppLike } from './github.js';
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
