import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewDiff } from './diff.js';
import { createFakeGithub, prFile } from '../testing/fakeGithub.js';
import { silentLogger } from '../testing/logger.js';

const review = (over: Record<string, unknown> = {}) => ({
  repoName: 'acme/api', prNumber: 7, installationId: 10, commitSha: 'head1', baseSha: null as string | null,
  issues: [{ file: 'src/a.ts' }, { file: 'src/a.ts' }, { file: 'src/gone.ts' }], ...over,
});
const compare = { status: 'ahead', files: [prFile('src/a.ts', ['const a = 1;']), prFile('src/other.ts')] };

test('a full review is compared from the pull request base, an incremental one from its own base', async () => {
  const full = createFakeGithub({ compare });
  await reviewDiff({ github: full.github, logger: silentLogger }, review());
  assert.deepEqual(full.calls.compares, [['base1', 'head1']]);

  const incremental = createFakeGithub({ compare });
  await reviewDiff({ github: incremental.github, logger: silentLogger }, review({ baseSha: 'prev' }));
  assert.deepEqual(incremental.calls.compares, [['prev', 'head1']]);
  assert.equal(incremental.calls.prs, 0);
});

test('only files with findings are returned, with no patch when the comparison lacks them', async () => {
  const { github } = createFakeGithub({ compare });
  const diff = await reviewDiff({ github, logger: silentLogger }, review());
  assert.equal(diff.available, true);
  assert.deepEqual(diff.files, [
    { filename: 'src/a.ts', patch: compare.files[0].patch },
    { filename: 'src/gone.ts', patch: null },
  ]);
});

test('a review without findings asks GitHub nothing', async () => {
  const { github, calls } = createFakeGithub();
  assert.deepEqual(await reviewDiff({ github, logger: silentLogger }, review({ issues: [] })), { available: true, files: [] });
  assert.equal(calls.compares.length, 0);
});

test('a diff GitHub cannot give is unavailable, not an error', async () => {
  const unavailable = { available: false, files: [] };
  const gone = createFakeGithub({ compare: null });
  assert.deepEqual(await reviewDiff({ github: gone.github, logger: silentLogger }, review()), unavailable);
  const broken = createFakeGithub({ fail: { compareCommits: new Error('500') } });
  assert.deepEqual(await reviewDiff({ github: broken.github, logger: silentLogger }, review()), unavailable);
  for (const missing of [{ installationId: null }, { commitSha: null }]) {
    const { github } = createFakeGithub({ compare });
    assert.deepEqual(await reviewDiff({ github, logger: silentLogger }, review(missing)), unavailable);
  }
});
