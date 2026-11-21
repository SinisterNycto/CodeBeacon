const test = require('node:test');
const assert = require('node:assert/strict');
const { commentableLines, formatDiff, normalizeReview, splitIssues, MAX_DIFF_CHARS } = require('./diffLines');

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

test('normalizeReview drops malformed issues and unknown verdicts', () => {
  const review = normalizeReview({
    summary: '  Adds caching. ',
    verdict: 'SHIP_IT',
    issues: [
      { file: 'a.js', line: '3', severity: 'CRITICAL', message: ' race ' },
      { file: '', line: 1, message: 'no file' },
      null,
    ],
  });

  assert.equal(review.verdict, 'COMMENT');
  assert.equal(review.summary, 'Adds caching.');
  assert.deepEqual(review.issues, [
    { file: 'a.js', line: 3, severity: 'critical', message: 'race' },
  ]);
});

test('formatDiff truncates oversized patches', () => {
  const text = formatDiff([{ filename: 'big.js', status: 'modified', patch: 'x'.repeat(MAX_DIFF_CHARS + 50) }]);
  assert.ok(text.length < MAX_DIFF_CHARS + 200);
  assert.match(text, /Diff truncated/);
});
