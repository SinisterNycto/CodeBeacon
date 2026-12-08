import test from 'node:test';
import assert from 'node:assert/strict';
import { caseFromFix, isSourceFile, pickEvenly, type BugRef } from './sources.js';

const ref: BugRef = { source: 'bugsinpy', project: 'demo', bug: 3 };
const meta = { repoUrl: 'https://github.com/example/demo', fixCommit: 'f1x', language: 'python' as const };
const buggy = 'def f(x):\n    if x > 0:\n        return 1\n    return 0\n';
const fixPatch = '@@ -1,3 +1,3 @@\n def f(x):\n-    if x > 0:\n+    if x >= 0:\n         return 1';

test('isSourceFile keeps source and drops tests, docs and other languages', () => {
  assert.equal(isSourceFile('pkg/core.py', 'python'), true);
  assert.equal(isSourceFile('lib/router/index.js', 'javascript'), true);
  for (const path of ['tests/test_core.py', 'pkg/test_core.py', 'pkg/core_test.py', 'test/app.js', 'lib/app.spec.js', 'lib/__tests__/a.js', 'docs/conf.py', 'README.md', 'lib/a.ts']) {
    assert.equal(isSourceFile(path, path.endsWith('.py') ? 'python' : 'javascript'), false, path);
  }
});

test('caseFromFix reverses the fix and finds the buggy line', async () => {
  const result = await caseFromFix(ref, meta, [{ filename: 'demo/core.py', status: 'modified', patch: fixPatch }], async () => buggy);
  assert.ok('case' in result);
  assert.equal(result.case.id, 'bugsinpy-demo-3');
  assert.deepEqual(result.case.files[0].groundTruth, [2]);
  assert.match(result.case.files[0].patch, /^-    if x >= 0:$/m);
  assert.match(result.case.files[0].patch, /^\+    if x > 0:$/m);
});

test('caseFromFix ignores test files in the fix', async () => {
  const result = await caseFromFix(ref, meta, [
    { filename: 'demo/core.py', status: 'modified', patch: fixPatch },
    { filename: 'tests/test_core.py', status: 'modified', patch: '@@ -1 +1,2 @@\n x\n+y' },
  ], async () => buggy);
  assert.ok('case' in result);
  assert.equal(result.case.files.length, 1);
});

test('caseFromFix rejects fixes the benchmark cannot use', async () => {
  const content = async () => buggy;
  const big = '@@ -1,1 +1,30 @@\n-a\n' + Array.from({ length: 29 }, (_, i) => `+l${i}`).join('\n') + '\n+a';
  const cases: Array<[string, Parameters<typeof caseFromFix>[2], string]> = [
    ['no source file', [{ filename: 'README.md', status: 'modified', patch: fixPatch }], 'no_source_files'],
    ['three files', ['a', 'b', 'c'].map((n) => ({ filename: `${n}.py`, status: 'modified' as const, patch: fixPatch })), 'too_many_files'],
    ['too big', [{ filename: 'a.py', status: 'modified', patch: big }], 'too_many_lines'],
    ['only additions', [{ filename: 'a.py', status: 'modified', patch: '@@ -1,2 +1,3 @@\n def f(x):\n+    check(x)\n     if x > 0:' }], 'only_additions'],
    ['new file', [{ filename: 'a.py', status: 'added', patch: '@@ -0,0 +1 @@\n+x' }], 'adds_or_removes_files'],
  ];
  for (const [name, files, reason] of cases) {
    const result = await caseFromFix(ref, meta, files, content);
    assert.deepEqual(result, { reject: reason }, name);
  }
});

test('caseFromFix rejects a fix whose patch does not match the buggy file', async () => {
  const result = await caseFromFix(ref, meta, [{ filename: 'demo/core.py', status: 'modified', patch: fixPatch }], async () => 'something else\n');
  assert.deepEqual(result, { reject: 'patch_mismatch' });
});

test('pickEvenly spreads picks across the list', () => {
  assert.deepEqual(pickEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [1, 5, 9]);
  assert.deepEqual(pickEvenly([1, 2], 3), [1, 2]);
  assert.deepEqual(pickEvenly([1, 2, 3], 1), [1]);
});
