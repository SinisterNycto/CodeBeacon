import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySnapshot, overlaySnapshot, runTool, MAX_TOOL_CHARS } from './tools.js';

const repo = memorySnapshot({
  'src/b.js': 'const total = add(1, 2);\nconst addAll = 3;\n',
  'src/a.js': 'export function add(a, b) {\n  return a + b;\n}\n',
});

test('read_file returns numbered lines from the start line', async () => {
  const out = await runTool(repo, { name: 'read_file', argument: 'src/a.js', startLine: 2 });
  assert.equal(out, 'src/a.js (3 lines)\n2 |   return a + b;\n3 | }');
});

test('search_code matches literal text, sorted by path', async () => {
  const out = await runTool(repo, { name: 'search_code', argument: 'add' });
  assert.deepEqual(out.split('\n'), [
    'src/a.js:1: export function add(a, b) {',
    'src/b.js:1: const total = add(1, 2);',
    'src/b.js:2: const addAll = 3;',
  ]);
});

test('find_references matches whole identifiers only', async () => {
  const out = await runTool(repo, { name: 'find_references', argument: 'add' });
  assert.ok(out.includes('src/a.js:1:'));
  assert.ok(!out.includes('addAll'));
});

test('a path outside the file list is refused', async () => {
  for (const argument of ['../../.env', '/etc/passwd', 'src/missing.js']) {
    assert.match(await runTool(repo, { name: 'read_file', argument }), /no such file/);
  }
});

test('long results are cut', async () => {
  const big = memorySnapshot({ 'big.txt': `${'needle xxxxxxxxxxxxxxxxxxxx\n'.repeat(2000)}` });
  for (const name of ['read_file', 'search_code'] as const) {
    const out = await runTool(big, { name, argument: name === 'read_file' ? 'big.txt' : 'needle' });
    assert.ok(out.length <= MAX_TOOL_CHARS, `${name}: ${out.length}`);
    assert.match(out, /truncated/);
  }
});

test('empty queries and no matches are answers, not errors', async () => {
  assert.match(await runTool(repo, { name: 'search_code', argument: '  ' }), /empty/);
  assert.match(await runTool(repo, { name: 'search_code', argument: 'zzz' }), /no matches/);
});

test('an overlay replaces and adds files', async () => {
  const over = overlaySnapshot(repo, { 'src/a.js': 'changed', 'new.js': 'x' });
  assert.equal(await over.readFile('src/a.js'), 'changed');
  assert.deepEqual(await over.listFiles(), ['new.js', 'src/a.js', 'src/b.js']);
});
