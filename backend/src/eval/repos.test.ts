import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buggyRefFor, dirSnapshot, tarballUrl } from './repos.js';
import type { EvalCase } from './cases.js';

test('a directory snapshot lists text files only and never follows links', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  writeFileSync(join(outside, 'secret.py'), 'KEY = 1');
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  mkdirSync(join(dir, 'pkg'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'pkg', 'a.py'), 'x = 1');
  writeFileSync(join(dir, 'node_modules', 'dep.js'), 'x');
  writeFileSync(join(dir, 'image.bin'), Buffer.from([1, 0, 2]));
  writeFileSync(join(dir, 'huge.txt'), 'x'.repeat(400_000));
  symlinkSync(join(outside, 'secret.py'), join(dir, 'link.py'));
  symlinkSync(outside, join(dir, 'linkdir'));

  const snapshot = dirSnapshot(dir);
  assert.deepEqual(await snapshot.listFiles(), ['pkg/a.py']);
  assert.equal(await snapshot.readFile('pkg/a.py'), 'x = 1');
  assert.equal(await snapshot.readFile('link.py'), null);
  assert.equal(await snapshot.readFile('../snap/pkg/a.py'), null);
});

const c = (over: Partial<EvalCase>): EvalCase => ({
  id: 'x', source: 'bugsjs', project: 'express', bug: 27, repoUrl: 'https://github.com/BugsJS/express',
  fixCommit: 'Bug-27-fix', language: 'javascript', files: [], ...over,
});

test('the buggy ref is the BugsJS tag, or read from the BugsInPy bug info', async () => {
  const never = async () => assert.fail('no request expected');
  assert.equal(await buggyRefFor(c({}), never), 'Bug-27');
  const info = async (url: string) => {
    assert.ok(url.endsWith('/projects/tqdm/bugs/9/bug.info'), url);
    return 'python_version="3.6.9"\nbuggy_commit_id="abc123def"\nfixed_commit_id="fff"\n';
  };
  assert.equal(await buggyRefFor(c({ source: 'bugsinpy', project: 'tqdm', bug: 9 }), info), 'abc123def');
  await assert.rejects(buggyRefFor(c({ source: 'bugsinpy', project: 'tqdm', bug: 9 }), async () => 'buggy_commit_id="x/../y"'), /commit/);
});

test('the tarball comes from codeload for the case repository', () => {
  assert.equal(tarballUrl(c({}), 'Bug-27'), 'https://codeload.github.com/BugsJS/express/tar.gz/Bug-27');
  assert.throws(() => tarballUrl(c({ repoUrl: 'https://evil.example/x/y' }), 'Bug-27'), /github/);
});
