import test from 'node:test';
import assert from 'node:assert/strict';
import { filterBySeverity, fingerprint, isRepeat, verdictFor } from './findings.js';
import type { ReviewIssue } from '../types.js';

const issue = (over: Partial<ReviewIssue> = {}): ReviewIssue => ({
  file: 'src/db.ts', line: 10, severity: 'warning', message: 'msg', ...over,
});

test('fingerprint ignores whitespace changes but not the path or the code', () => {
  assert.equal(fingerprint('a.ts', '  const x =  1;'), fingerprint('a.ts', 'const x = 1;'));
  assert.notEqual(fingerprint('a.ts', 'const x = 1;'), fingerprint('b.ts', 'const x = 1;'));
  assert.notEqual(fingerprint('a.ts', 'const x = 1;'), fingerprint('a.ts', 'const x = 2;'));
});

test('a reworded finding on the same code is a repeat, even after the line moved', () => {
  const fp = fingerprint('src/db.ts', 'db.query("SELECT * FROM users WHERE id = " + id)');
  const earlier = [{ file: 'src/db.ts', line: 10, message: 'Possible SQL injection: user input is concatenated into the query.', fingerprint: fp }];
  const now = { file: 'src/db.ts', line: 42, message: 'The query concatenates user input, which allows SQL injection.', fingerprint: fp };
  assert.equal(isRepeat(now, earlier), true);
});

test('a near-identical message a few lines away is a repeat without a fingerprint match', () => {
  const earlier = [{ file: 'src/db.ts', line: 10, message: 'Connection is never released back to the pool on error.', fingerprint: 'a' }];
  const now = { file: 'src/db.ts', line: 14, message: 'The connection is never released back to the pool on errors.', fingerprint: 'b' };
  assert.equal(isRepeat(now, earlier), true);
});

test('a different problem on the same line is not a repeat', () => {
  const earlier = [{ file: 'src/db.ts', line: 10, message: 'Possible SQL injection: user input is concatenated into the query.', fingerprint: 'same' }];
  const now = { file: 'src/db.ts', line: 10, message: 'Missing await: the promise rejection is never handled.', fingerprint: 'same' };
  assert.equal(isRepeat(now, earlier), false);
});

test('the same message in another file is not a repeat', () => {
  const earlier = [{ file: 'src/a.ts', line: 10, message: 'Missing await on save.', fingerprint: 'x' }];
  assert.equal(isRepeat({ file: 'src/b.ts', line: 10, message: 'Missing await on save.', fingerprint: 'x' }, earlier), false);
});

test('filterBySeverity drops findings below the threshold', () => {
  const issues = [issue({ severity: 'suggestion' }), issue({ severity: 'warning' }), issue({ severity: 'critical' })];
  assert.equal(filterBySeverity(issues, 'suggestion').length, 3);
  assert.deepEqual(filterBySeverity(issues, 'warning').map((i) => i.severity), ['warning', 'critical']);
  assert.deepEqual(filterBySeverity(issues, 'critical').map((i) => i.severity), ['critical']);
});

test('verdictFor is informational and derived from severities', () => {
  assert.equal(verdictFor([]), 'APPROVE');
  assert.equal(verdictFor([issue({ severity: 'suggestion' })]), 'COMMENT');
  assert.equal(verdictFor([issue({ severity: 'warning' }), issue({ severity: 'critical' })]), 'REQUEST_CHANGES');
});
