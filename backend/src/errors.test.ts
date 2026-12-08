import test from 'node:test';
import assert from 'node:assert/strict';
import { isRetryable, ReviewParseError, errorMessage } from './errors.js';

const withStatus = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

test('429 and 5xx responses are retryable', () => {
  for (const status of [429, 500, 502, 503, 504]) assert.equal(isRetryable(withStatus(status)), true, String(status));
});

test('other 4xx responses are not retryable', () => {
  for (const status of [400, 401, 403, 404, 422]) assert.equal(isRetryable(withStatus(status)), false, String(status));
});

test('network failures are retryable', () => {
  assert.equal(isRetryable(new TypeError('fetch failed')), true);
  assert.equal(isRetryable(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })), true);
  assert.equal(isRetryable(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), true);
  assert.equal(isRetryable(new TypeError('fetch failed', { cause: { code: 'EAI_AGAIN' } })), true);
});

test('a status nested in a response object is read too', () => {
  assert.equal(isRetryable({ message: 'quota', response: { status: 429 } }), true);
});

test('parse failures and plain errors are not retryable', () => {
  assert.equal(isRetryable(new ReviewParseError('not json')), false);
  assert.equal(isRetryable(new Error('something else')), false);
  assert.equal(isRetryable(undefined), false);
});

test('errorMessage is short and never throws', () => {
  assert.equal(errorMessage(withStatus(503)), 'HTTP 503');
  assert.equal(errorMessage('plain'), 'plain');
  assert.equal(errorMessage(new Error('x'.repeat(2000))).length, 500);
});
