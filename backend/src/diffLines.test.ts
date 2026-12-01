import test from 'node:test';
import assert from 'node:assert/strict';
import { commentableLines, normalizeFileReview, splitIssues } from './diffLines.js';

test('commentable lines follow the new-file side of a hunk', () => {
  const patch = [
    '@@ -10,4 +10,5 @@',
    ' context',
    '-removed',
    '+added',
    ' tail',
  ].join('\n');

  const lines = commentableLines(patch);
  assert.deepEqual([...lines], [10, 11, 12]);
});

test('splitIssues keeps only lines GitHub can comment on', () => {
  const lineMap = new Map([['src/a.js', new Set([4])]]);
  const { inline, unmet } = splitIssues([
    { file: 'src/a.js', line: 4, message: 'real' },
    { file: 'src/a.js', line: 99, message: 'invented' },
    { file: 'missing.js', line: 1, message: 'wrong file' },
  ], lineMap);

  assert.equal(inline.length, 1);
  assert.equal(unmet.length, 2);
});

test('normalizeFileReview pins issues to the file and drops malformed ones', () => {
  const review = normalizeFileReview({
    summary: '  Adds caching. ',
    issues: [
      { file: 'elsewhere.js', line: '3', severity: 'CRITICAL', message: ' race ' },
      { line: 1, message: '' },
      { line: 'x', severity: 'odd', message: 'no line' },
      null,
    ],
  }, 'a.js');
  assert.equal(review.summary, 'Adds caching.');
  assert.deepEqual(review.issues, [
    { file: 'a.js', line: 3, severity: 'critical', message: 'race' },
    { file: 'a.js', line: 0, severity: 'suggestion', message: 'no line' },
  ]);
});
