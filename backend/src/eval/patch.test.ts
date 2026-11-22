import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch, changedLineCount, groundTruthLines, reversePatch, splitFilePatches } from './patch.js';

// A fix: line 2 changed, a guard inserted after line 11, and the last line
// rewritten where the old file had no trailing newline.
const fix = [
  '@@ -1,4 +1,4 @@ def f(x):',
  ' a',
  '-if x > 0:',
  '+if x >= 0:',
  ' c',
  ' d',
  '@@ -10,4 +10,6 @@ def g(y):',
  ' x = load()',
  ' y = x.get()',
  '+if y is None:',
  '+    return',
  ' use(y)',
  '-end',
  '\\ No newline at end of file',
  '+end',
].join('\n');

test('reversePatch swaps the hunk ranges and signs, removals first', () => {
  assert.equal(reversePatch(fix), [
    '@@ -1,4 +1,4 @@ def f(x):',
    ' a',
    '-if x >= 0:',
    '+if x > 0:',
    ' c',
    ' d',
    '@@ -10,6 +10,4 @@ def g(y):',
    ' x = load()',
    ' y = x.get()',
    '-if y is None:',
    '-    return',
    ' use(y)',
    '-end',
    '+end',
    '\\ No newline at end of file',
  ].join('\n'));
});

test('reversing twice gives the original patch back', () => {
  assert.equal(reversePatch(reversePatch(fix)), fix);
});

test('reversePatch keeps a header without counts as it is', () => {
  assert.equal(reversePatch('@@ -3 +3 @@\n-a\n+b'), '@@ -3 +3 @@\n-b\n+a');
});

test('groundTruthLines: buggy lines the fix changed, and both sides of what it inserted', () => {
  const buggy = reversePatch(fix);
  // Line 2 is the wrong condition. Lines 11 and 12 surround the missing guard.
  // Line 13 is "end" (rewritten only for its newline).
  assert.deepEqual(groundTruthLines(buggy), [2, 11, 12, 13]);
});

test('groundTruthLines for a lone deletion at the top of a hunk', () => {
  assert.deepEqual(groundTruthLines('@@ -5,3 +5,2 @@\n-check()\n a\n b'), [4, 5]);
});

test('changedLineCount counts added and removed lines only', () => {
  assert.equal(changedLineCount(fix), 6);
});

test('splitFilePatches splits a git diff into per-file hunks', () => {
  const diff = [
    'diff --git a/pkg/one.py b/pkg/one.py',
    'index 111..222 100644',
    '--- a/pkg/one.py',
    '+++ b/pkg/one.py',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    'diff --git a/pkg/new.py b/pkg/new.py',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/pkg/new.py',
    '@@ -0,0 +1 @@',
    '+x',
    'diff --git a/gone.py b/gone.py',
    'deleted file mode 100644',
    '--- a/gone.py',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-y',
    '',
  ].join('\n');
  assert.deepEqual(splitFilePatches(diff), [
    { filename: 'pkg/one.py', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
    { filename: 'pkg/new.py', status: 'added', patch: '@@ -0,0 +1 @@\n+x' },
    { filename: 'gone.py', status: 'removed', patch: '@@ -1 +0,0 @@\n-y' },
  ]);
});

test('applyPatch turns the old file into the new one, and the reverse patch undoes it', () => {
  const before = 'def f(x):\n    if x >= 0:\n        return 1\n    return 0\n';
  const fixPatch = '@@ -1,3 +1,3 @@\n def f(x):\n-    if x >= 0:\n+    if x > 0:\n         return 1';
  const after = applyPatch(before, fixPatch);
  assert.equal(after, 'def f(x):\n    if x > 0:\n        return 1\n    return 0\n');
  assert.equal(applyPatch(after, reversePatch(fixPatch)), before);
});

test('applyPatch handles inserted lines and a missing newline at the end of the file', () => {
  const before = 'a\nb\nend';
  const fixPatch = '@@ -1,3 +1,4 @@\n a\n+guard\n b\n-end\n\\ No newline at end of file\n+end()';
  const after = applyPatch(before, fixPatch);
  assert.equal(after, 'a\nguard\nb\nend()\n');
  assert.equal(applyPatch(after, reversePatch(fixPatch)), before);
});

test('applyPatch refuses a patch that does not match the file', () => {
  assert.throws(() => applyPatch('x\ny\n', '@@ -1,2 +1,2 @@\n x\n-z\n+w'), /does not apply at line 2/);
});
