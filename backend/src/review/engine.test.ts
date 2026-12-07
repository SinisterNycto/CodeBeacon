import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewFiles } from './engine.js';
import { fingerprint } from './findings.js';
import { DEFAULT_REPO_CONFIG } from './repoConfig.js';
import { ReviewParseError } from '../errors.js';
import type { FileReview, FileReviewInput, PullRequestFile, Reviewer } from '../types.js';

const file = (filename: string, patch = '@@ -1,2 +1,2 @@\n-old\n+const x = 1;\n keep'): PullRequestFile => ({
  filename, status: 'modified', patch, additions: 1, deletions: 1,
});

function fakeReviewer(answer: (input: FileReviewInput) => FileReview | Error | Promise<FileReview | Error>) {
  const inputs: FileReviewInput[] = [];
  let active = 0;
  let maxActive = 0;
  const reviewer: Pick<Reviewer, 'reviewFile'> = {
    async reviewFile(input) {
      inputs.push(input);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      const result = await answer(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { reviewer, inputs, maxActive: () => maxActive };
}

const base = {
  prTitle: 'Add thing',
  repoConfig: DEFAULT_REPO_CONFIG,
  earlier: [],
  concurrency: 2,
  contentFor: async () => null,
};

test('one model call per file, with bounded concurrency', async () => {
  const { reviewer, inputs, maxActive } = fakeReviewer(() => ({ summary: 'ok', issues: [] }));
  const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((name) => file(name));
  const result = await reviewFiles({ ...base, files, reviewer });
  assert.equal(inputs.length, 5);
  assert.ok(maxActive() <= 2);
  assert.deepEqual(result.fileSummaries.map((s) => s.filename).sort(), ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']);
});

test('the model gets numbered hunks, file context, rules and earlier findings for that file', async () => {
  const { reviewer, inputs } = fakeReviewer(() => ({ summary: 'ok', issues: [] }));
  await reviewFiles({
    ...base,
    files: [file('a.ts')],
    reviewer,
    repoConfig: { ...DEFAULT_REPO_CONFIG, rules: ['No any.'] },
    contentFor: async () => 'const x = 1;\nkeep',
    earlier: [
      { file: 'a.ts', line: 1, message: 'old finding', fingerprint: 'f' },
      { file: 'other.ts', line: 1, message: 'elsewhere', fingerprint: 'g' },
    ],
  });
  assert.match(inputs[0].numberedPatch, /1 \+ const x = 1;/);
  assert.equal(inputs[0].context, '1 | const x = 1;\n2 | keep');
  assert.deepEqual(inputs[0].rules, ['No any.']);
  assert.deepEqual(inputs[0].earlier, [{ line: 1, message: 'old finding' }]);
  assert.equal(inputs[0].prTitle, 'Add thing');
});

test('issues get the file path and a fingerprint of their line', async () => {
  const { reviewer } = fakeReviewer(() => ({ summary: 'ok', issues: [{ file: 'a.ts', line: 1, severity: 'warning', message: 'x' }] }));
  const result = await reviewFiles({ ...base, files: [file('a.ts')], reviewer });
  assert.equal(result.issues[0].file, 'a.ts');
  assert.equal(result.issues[0].fingerprint, fingerprint('a.ts', 'const x = 1;'));
});

test('findings below the threshold are dropped and counted', async () => {
  const { reviewer } = fakeReviewer(() => ({
    summary: 'ok',
    issues: [
      { file: 'a.ts', line: 1, severity: 'suggestion', message: 'nit' },
      { file: 'a.ts', line: 1, severity: 'critical', message: 'bug' },
    ],
  }));
  const result = await reviewFiles({ ...base, files: [file('a.ts')], reviewer, repoConfig: { ...DEFAULT_REPO_CONFIG, severityThreshold: 'warning' } });
  assert.deepEqual(result.issues.map((i) => i.message), ['bug']);
  assert.equal(result.belowThreshold, 1);
});

test('repeats of earlier findings are dropped and counted', async () => {
  const { reviewer } = fakeReviewer(() => ({
    summary: 'ok',
    issues: [{ file: 'a.ts', line: 1, severity: 'warning', message: 'Missing await on save call.' }],
  }));
  const earlier = [{ file: 'a.ts', line: 3, message: 'Missing await on the save call.', fingerprint: 'zzz' }];
  const result = await reviewFiles({ ...base, files: [file('a.ts')], reviewer, earlier });
  assert.equal(result.issues.length, 0);
  assert.equal(result.repeats, 1);
});

test('one unreadable file is reported and the others are kept', async () => {
  const { reviewer } = fakeReviewer((input) => (input.filename === 'bad.ts'
    ? new ReviewParseError('nope')
    : { summary: 'ok', issues: [{ file: input.filename, line: 1, severity: 'warning', message: 'x' }] }));
  const result = await reviewFiles({ ...base, files: [file('good.ts'), file('bad.ts')], reviewer });
  assert.deepEqual(result.failedFiles, ['bad.ts']);
  assert.equal(result.issues.length, 1);
});

test('every file unreadable -> ReviewParseError', async () => {
  const { reviewer } = fakeReviewer(() => new ReviewParseError('nope'));
  await assert.rejects(reviewFiles({ ...base, files: [file('a.ts'), file('b.ts')], reviewer }), ReviewParseError);
});

test('a rate limit propagates so the whole run is retried', async () => {
  const { reviewer } = fakeReviewer(() => Object.assign(new Error('quota'), { status: 429 }));
  await assert.rejects(reviewFiles({ ...base, files: [file('a.ts')], reviewer }), /quota/);
});

test('when one file throws, the calls in flight finish before the error propagates and no more start', async () => {
  const quota = Object.assign(new Error('quota'), { status: 429 });
  const started: string[] = [];
  const finished: string[] = [];
  const reviewer: Pick<Reviewer, 'reviewFile'> = {
    async reviewFile({ filename }) {
      started.push(filename);
      if (filename === 'a.ts') throw quota;
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished.push(filename);
      return { summary: 'ok', issues: [] };
    },
  };
  const files = ['a.ts', 'b.ts', 'c.ts'].map((name) => file(name));
  await assert.rejects(reviewFiles({ ...base, files, reviewer }), (error) => error === quota);
  assert.deepEqual(finished, ['b.ts']);
  assert.deepEqual(started.sort(), ['a.ts', 'b.ts']);
});

test('contextMaxChars caps the file context sent to the model', async () => {
  const content = Array.from({ length: 300 }, (_, i) => `line ${i + 1} ${'x'.repeat(100)}`).join('\n');
  const { reviewer, inputs } = fakeReviewer(() => ({ summary: 's', issues: [] }));
  await reviewFiles({ ...base, files: [file('a.ts')], reviewer, contentFor: async () => content, contextMaxChars: 4_000 });
  assert.ok((inputs[0].context ?? '').length <= 4_100);
  assert.ok(inputs[0].context?.includes('line 1 '));
});

test('a verify step drops rejected findings and sees the lines around each one', async () => {
  const { reviewer } = fakeReviewer(() => ({ summary: 's', issues: [
    { file: 'a.ts', line: 1, severity: 'warning', message: 'keep me' },
    { file: 'a.ts', line: 2, severity: 'warning', message: 'drop me' },
  ] }));
  const seen: Array<{ context: string | null; numberedPatch: string }> = [];
  const result = await reviewFiles({
    ...base,
    files: [file('a.ts')],
    reviewer,
    contentFor: async () => 'const x = 1;\nkeep',
    verify: async (finding, about) => {
      seen.push(about);
      return finding.message === 'keep me';
    },
  });
  assert.deepEqual(result.issues.map((i) => i.message), ['keep me']);
  assert.deepEqual(result.rejected.map((i) => i.message), ['drop me']);
  assert.equal(seen[0].context, '1 | const x = 1;\n2 | keep');
  assert.match(seen[0].numberedPatch, /1 \+ const x = 1;/);
});

test('without a verify step nothing is rejected', async () => {
  const { reviewer } = fakeReviewer(() => ({ summary: 's', issues: [{ file: 'a.ts', line: 1, severity: 'warning', message: 'x' }] }));
  const result = await reviewFiles({ ...base, files: [file('a.ts')], reviewer });
  assert.equal(result.issues.length, 1);
  assert.deepEqual(result.rejected, []);
});
