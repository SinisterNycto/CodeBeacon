import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controlCase, loadCases, patchMatchesContent, prTitleFor, validateCase, type EvalCase } from './cases.js';

const buggyContent = 'def f(x):\n    if x > 0:\n        return 1\n    return 0\n';
const patch = '@@ -1,3 +1,3 @@\n def f(x):\n-    if x >= 0:\n+    if x > 0:\n         return 1';

function makeCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    id: 'bugsinpy-demo-1',
    source: 'bugsinpy',
    project: 'demo',
    bug: 1,
    repoUrl: 'https://github.com/example/demo',
    fixCommit: 'abc123',
    language: 'python',
    files: [{ filename: 'demo/core.py', buggyContent, patch, groundTruth: [2] }],
    ...overrides,
  };
}

test('patchMatchesContent checks the new side of the patch against the file', () => {
  assert.equal(patchMatchesContent(patch, buggyContent), true);
  assert.equal(patchMatchesContent(patch, buggyContent.replace('x > 0', 'x < 0')), false);
});

test('validateCase accepts a good case', () => {
  assert.deepEqual(validateCase(makeCase()), []);
});

test('validateCase rejects ground truth outside the file or no ground truth', () => {
  const outside = makeCase({ files: [{ filename: 'demo/core.py', buggyContent, patch, groundTruth: [2, 99] }] });
  assert.match(validateCase(outside).join(' '), /outside/);
  const none = makeCase({ files: [{ filename: 'demo/core.py', buggyContent, patch, groundTruth: [] }] });
  assert.match(validateCase(none).join(' '), /no ground truth/);
});

test('validateCase rejects a patch that does not match the buggy file', () => {
  const wrong = makeCase({ files: [{ filename: 'demo/core.py', buggyContent: 'x\ny\nz\n', patch, groundTruth: [2] }] });
  assert.match(validateCase(wrong).join(' '), /does not match/);
});

test('loadCases reads, validates and sorts by id, and can pick ids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cases-'));
  writeFileSync(join(dir, 'b.json'), JSON.stringify(makeCase({ id: 'b-case' })));
  writeFileSync(join(dir, 'a.json'), JSON.stringify(makeCase({ id: 'a-case' })));
  writeFileSync(join(dir, 'notes.txt'), 'ignored');
  assert.deepEqual(loadCases(dir).map((c) => c.id), ['a-case', 'b-case']);
  assert.deepEqual(loadCases(dir, { ids: ['b-case'] }).map((c) => c.id), ['b-case']);
  assert.throws(() => loadCases(dir, { ids: ['missing'] }), /missing/);
});

test('loadCases refuses an invalid case file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cases-'));
  writeFileSync(join(dir, 'bad.json'), JSON.stringify(makeCase({ files: [] })));
  assert.throws(() => loadCases(dir), /bad\.json/);
});

test('prTitleFor names the files and never the fix', () => {
  const c = makeCase({
    files: [
      { filename: 'demo/core.py', buggyContent, patch, groundTruth: [2] },
      { filename: 'demo/util.py', buggyContent, patch, groundTruth: [2] },
    ],
  });
  assert.equal(prTitleFor(c), 'Update core.py, util.py');
});

test('controlCase is the original fix as the PR: fixed content, the fix patch, the fixed lines', () => {
  const clean = controlCase(makeCase());
  assert.equal(clean.id, 'bugsinpy-demo-1');
  assert.equal(clean.files[0].buggyContent, 'def f(x):\n    if x >= 0:\n        return 1\n    return 0\n');
  assert.match(clean.files[0].patch, /^-    if x > 0:$/m);
  assert.match(clean.files[0].patch, /^\+    if x >= 0:$/m);
  assert.deepEqual(clean.files[0].groundTruth, [2]);
  assert.deepEqual(validateCase(clean), []);
});

test('every benchmark case has a valid control', () => {
  const cases = loadCases(fileURLToPath(new URL('../../eval/cases/', import.meta.url)));
  assert.ok(cases.length > 0);
  for (const c of cases) {
    const clean = controlCase(c);
    assert.deepEqual(validateCase(clean), [], c.id);
    for (const [i, f] of clean.files.entries()) {
      assert.equal(f.buggyContent === c.files[i].buggyContent, false, `${c.id}: control content is unchanged`);
    }
  }
});
