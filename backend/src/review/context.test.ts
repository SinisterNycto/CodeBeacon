import test from 'node:test';
import assert from 'node:assert/strict';
import { contextExcerpt, hunkRanges, numberPatch, patchLineText } from './context.js';

const patch = [
  '@@ -1,3 +1,3 @@',
  ' import x from "x";',
  '-const a = 1;',
  '+const a = 2;',
  ' export default a;',
  '@@ -20,2 +20,3 @@ function f() {',
  ' return a;',
  '+// new',
  ' }',
  '\\ No newline at end of file',
].join('\n');

test('numberPatch prefixes new-file line numbers and blanks removed lines', () => {
  assert.equal(numberPatch(patch), [
    '@@ -1,3 +1,3 @@',
    '    1   import x from "x";',
    '      - const a = 1;',
    '    2 + const a = 2;',
    '    3   export default a;',
    '@@ -20,2 +20,3 @@ function f() {',
    '   20   return a;',
    '   21 + // new',
    '   22   }',
  ].join('\n'));
});

test('hunkRanges gives the new-file span of each hunk', () => {
  assert.deepEqual(hunkRanges(patch), [[1, 3], [20, 22]]);
  assert.deepEqual(hunkRanges('@@ -5,2 +4,0 @@\n-a\n-b'), [[4, 4]]);
});

test('patchLineText maps new-file lines to their text', () => {
  const lines = patchLineText(patch);
  assert.equal(lines.get(2), 'const a = 2;');
  assert.equal(lines.get(21), '// new');
  assert.equal(lines.has(4), false);
});

test('a short file is sent whole, numbered', () => {
  const content = 'a\nb\nc';
  assert.equal(contextExcerpt(content, [[2, 2]]), '1 | a\n2 | b\n3 | c');
});

test('a long file is cut to merged windows around the hunks', () => {
  const content = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n');
  const text = contextExcerpt(content, [[100, 101], [110, 110], [900, 900]], { radius: 5 });
  const numbers = text.split('\n').filter((l) => /^\s*\d+ \|/.test(l)).map((l) => Number(l.split('|')[0]));
  assert.equal(numbers[0], 95);
  assert.ok(numbers.includes(115));
  assert.ok(!numbers.includes(116));
  assert.ok(numbers.includes(895) && numbers.includes(905));
  assert.match(text, /\.\.\./);
});

test('context is capped in size', () => {
  const content = Array.from({ length: 300 }, () => 'x'.repeat(500)).join('\n');
  const text = contextExcerpt(content, [[1, 1]], { maxChars: 10_000 });
  assert.ok(text.length < 10_200);
  assert.match(text, /context truncated/);
});

test('a short file that is too big to send whole falls back to windows around the change', () => {
  const content = Array.from({ length: 300 }, (_, i) => `line ${i + 1} ${'x'.repeat(100)}`).join('\n');
  const text = contextExcerpt(content, [[280, 280]], { radius: 5, maxChars: 10_000 });
  assert.ok(text.includes('line 280 '));
  assert.ok(!text.includes('line 1 '));
  assert.doesNotMatch(text, /context truncated/);
});
