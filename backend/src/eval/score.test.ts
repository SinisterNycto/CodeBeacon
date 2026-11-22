import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreCase, summarize, type CaseResult } from './score.js';
import type { EvalCase } from './cases.js';

const c = {
  id: 'x',
  files: [
    { filename: 'a.py', groundTruth: [10] },
    { filename: 'b.py', groundTruth: [40, 41] },
  ],
} as unknown as EvalCase;

const f = (file: string, line: number, severity: 'critical' | 'warning' | 'suggestion' = 'warning') => ({ file, line, severity, message: 'm' });

test('a finding 3 lines off still hits, 4 lines off does not', () => {
  assert.equal(scoreCase(c, [f('a.py', 13)]).hits, 1);
  assert.equal(scoreCase(c, [f('a.py', 7)]).hits, 1);
  assert.deepEqual(scoreCase(c, [f('a.py', 14)]), { caught: false, findings: 1, hits: 0, falsePositives: 1 });
});

test('a finding on the right line in another file is a false positive', () => {
  assert.deepEqual(scoreCase(c, [f('b.py', 10)]), { caught: false, findings: 1, hits: 0, falsePositives: 1 });
});

test('two findings on the same bug: the case is caught once, both are hits', () => {
  assert.deepEqual(scoreCase(c, [f('b.py', 40), f('b.py', 42), f('a.py', 100)]), { caught: true, findings: 3, hits: 2, falsePositives: 1 });
});

function result(id: string, findings: ReturnType<typeof f>[], extra: Partial<CaseResult> = {}): CaseResult {
  return { id, findings: findings.map((x) => ({ ...x, hit: x.line === 10 })), failedFiles: [], usage: { inputTokens: 10, outputTokens: 2 }, ms: 5, ...extra };
}

test('summarize computes recall, precision and false positives per case, all and warning+', () => {
  const s = summarize([
    result('one', [f('a.py', 10, 'suggestion'), f('a.py', 50, 'critical')]),
    result('two', [f('a.py', 10, 'critical')]),
    result('three', []),
    result('four', [], { error: 'boom' }),
  ]);
  assert.equal(s.cases, 3);
  assert.equal(s.errors, 1);
  assert.deepEqual(s.all, { caught: 2, recall: 2 / 3, findings: 3, hits: 2, precision: 2 / 3, falsePositivesPerCase: 1 / 3 });
  assert.deepEqual(s.strict, { caught: 1, recall: 1 / 3, findings: 2, hits: 1, precision: 1 / 2, falsePositivesPerCase: 1 / 3 });
  assert.deepEqual(s.usage, { inputTokens: 30, outputTokens: 6 });
});

test('precision is null with no findings', () => {
  assert.equal(summarize([result('one', [])]).all.precision, null);
  assert.equal(summarize([]).all.recall, null);
});

test('summary.control is null when no case ran the control', () => {
  assert.equal(summarize([result('one', [])]).control, null);
});

test('summarize scores the clean-fix control: flagged fixes and net recall', () => {
  const clean = (findings: ReturnType<typeof f>[], error?: string) => ({
    findings: findings.map((x) => ({ ...x, hit: x.line === 10 })), failedFiles: [], ...(error ? { error } : {}),
  });
  const s = summarize([
    // caught, and the clean fix flagged by a suggestion only
    result('one', [f('a.py', 10)], { control: clean([f('a.py', 10, 'suggestion'), f('a.py', 70)]) }),
    // caught, clean fix left alone
    result('two', [f('a.py', 10)], { control: clean([]) }),
    // missed, clean fix flagged by a warning
    result('three', [], { control: clean([f('a.py', 10)]) }),
    // the control errored: out of the control metrics, still in recall
    result('four', [f('a.py', 10)], { control: clean([], 'boom') }),
  ]);
  assert.equal(s.cases, 4);
  assert.equal(s.control?.cases, 3);
  assert.equal(s.control?.errors, 1);
  assert.deepEqual(s.control?.all, { flagged: 2, flaggedRate: 2 / 3, findingsPerCase: 1, netCaught: 1, netRecall: 1 / 3 });
  assert.deepEqual(s.control?.strict, { flagged: 1, flaggedRate: 1 / 3, findingsPerCase: 2 / 3, netCaught: 2, netRecall: 2 / 3 });
});
