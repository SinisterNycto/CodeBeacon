import test from 'node:test';
import assert from 'node:assert/strict';
import { feedbackStats } from './rate.js';

const comment = (thumbsUp: number, thumbsDown: number, resolved = false) => ({ thumbsUp, thumbsDown, resolved });
const outcome = (c: ReturnType<typeof comment>) => {
  const { accepted, rejected, noSignal } = feedbackStats([c]);
  return accepted ? 'accepted' : rejected ? 'rejected' : noSignal ? 'no signal' : 'not counted';
};

test('reactions decide first; resolved counts only when nobody reacted', () => {
  assert.equal(outcome(comment(1, 0)), 'accepted');
  assert.equal(outcome(comment(2, 1)), 'accepted');
  assert.equal(outcome(comment(0, 1)), 'rejected');
  assert.equal(outcome(comment(0, 1, true)), 'rejected');
  assert.equal(outcome(comment(1, 2)), 'rejected');
  assert.equal(outcome(comment(0, 0, true)), 'accepted');
  assert.equal(outcome(comment(0, 0)), 'no signal');
  // A split vote is a reaction both ways: resolving does not settle it.
  assert.equal(outcome(comment(1, 1)), 'no signal');
  assert.equal(outcome(comment(1, 1, true)), 'no signal');
});

test('the rate leaves out comments with no signal, and its parts are returned', () => {
  assert.deepEqual(feedbackStats([comment(1, 0), comment(0, 0, true), comment(0, 3, true), comment(0, 0)]), {
    comments: 4, accepted: 2, rejected: 1, noSignal: 1, acceptanceRate: 2 / 3, thumbsUp: 1, thumbsDown: 3, resolved: 2,
  });
});

test('with no signal at all there is no rate, not zero', () => {
  assert.equal(feedbackStats([comment(0, 0)]).acceptanceRate, null);
  assert.deepEqual(feedbackStats([]), {
    comments: 0, accepted: 0, rejected: 0, noSignal: 0, acceptanceRate: null, thumbsUp: 0, thumbsDown: 0, resolved: 0,
  });
});
