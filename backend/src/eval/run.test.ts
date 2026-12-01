import test from 'node:test';
import assert from 'node:assert/strict';
import { runEval } from './run.js';
import { QuotaExhaustedError } from './throttle.js';
import { memorySnapshot } from '../review/tools.js';
import { CacheMissError } from './cache.js';
import { silentLogger } from '../testing/logger.js';
import type { EvalCase } from './cases.js';
import type { GenerateRequest, ModelProvider } from '../model/provider.js';

const buggyContent = 'def f(x):\n    if x > 0:\n        return 1\n    return 0\n\n\ndef g():\n    pass\n    return None\n';
const patch = '@@ -1,3 +1,3 @@\n def f(x):\n-    if x >= 0:\n+    if x > 0:\n         return 1';

function makeCase(id: string): EvalCase {
  return {
    id, source: 'bugsinpy', project: 'demo', bug: 1, repoUrl: 'https://github.com/example/demo', fixCommit: 'f1x', language: 'python',
    files: [{ filename: 'demo/core.py', buggyContent, patch, groundTruth: [2] }],
  };
}

function provider(answer: (request: GenerateRequest) => string) {
  const calls: GenerateRequest[] = [];
  const p: ModelProvider = {
    async generate(request) {
      calls.push(request);
      return { text: answer(request), model: request.model, usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
  return { provider: p, calls };
}

const hit = JSON.stringify({ summary: 's', issues: [
  { line: 2, severity: 'critical', message: 'x == 0 is no longer handled' },
  { line: 9, severity: 'suggestion', message: 'add a docstring' },
] });

test('runs the real engine over a case, with no fallback, and scores it', async () => {
  const { provider: p, calls } = provider(() => hit);
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'vendor/m', prompt: 'focused', logger: silentLogger });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'vendor/m');
  assert.match(calls[0].system, /at most 5 issues/);
  assert.match(calls[0].prompt, /Pull request title: Update core\.py/);
  assert.match(calls[0].prompt, /    2 \+     if x > 0:/);
  assert.ok(!calls[0].prompt.includes('f1x'));

  assert.equal(result.complete, true);
  assert.deepEqual(result.cases[0].findings.map((f) => [f.line, f.hit]), [[2, true], [9, false]]);
  assert.deepEqual(result.cases[0].usage, { inputTokens: 100, outputTokens: 10 });
  assert.equal(result.summary.all.recall, 1);
  assert.equal(result.summary.all.precision, 0.5);
  assert.equal(result.summary.strict.precision, 1);
});

test('unreadable answers count as a missed case with failed files, not an error', async () => {
  const { provider: p } = provider(() => 'not json');
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'default', logger: silentLogger });
  assert.equal(result.cases[0].error, undefined);
  assert.deepEqual(result.cases[0].failedFiles, ['demo/core.py']);
  assert.equal(result.summary.all.recall, 0);
});

test('one case erroring does not stop the run', async () => {
  let n = 0;
  const p: ModelProvider = {
    async generate(request) {
      if (n++ === 0) throw Object.assign(new Error('bad request'), { status: 400 });
      return { text: hit, model: request.model, usage: null };
    },
  };
  const result = await runEval({ cases: [makeCase('a'), makeCase('b')], provider: p, model: 'm', prompt: 'default', logger: silentLogger });
  assert.match(result.cases[0].error ?? '', /bad request/);
  assert.equal(result.cases[1].error, undefined);
  assert.equal(result.summary.cases, 1);
  assert.equal(result.summary.errors, 1);
  assert.equal(result.complete, true);
});

test('a used-up quota stops the run and marks it incomplete', async () => {
  let n = 0;
  const p: ModelProvider = {
    async generate(request) {
      if (n++ === 1) throw new QuotaExhaustedError('free-models-per-day');
      return { text: hit, model: request.model, usage: null };
    },
  };
  const result = await runEval({ cases: [makeCase('a'), makeCase('b'), makeCase('c')], provider: p, model: 'm', prompt: 'default', logger: silentLogger });
  assert.equal(result.complete, false);
  assert.deepEqual(result.cases.map((c) => c.id), ['a']);
  assert.equal(n, 2);
});

test('a replay cache miss stops the run instead of counting as a case error', async () => {
  const p: ModelProvider = { async generate() { throw new CacheMissError('no recorded answer'); } };
  await assert.rejects(
    runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'default', logger: silentLogger }),
    CacheMissError,
  );
});

test('with control, each case is also reviewed as the original fix', async () => {
  // Flags line 2 on both versions: catches the bug and raises a false alarm on the fix.
  const { provider: p, calls } = provider(() => JSON.stringify({ summary: 's', issues: [{ line: 2, severity: 'warning', message: 'm' }] }));
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'default', logger: silentLogger, control: true });

  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /    2 \+     if x >= 0:/);
  assert.match(calls[1].prompt, / 2 \|     if x >= 0:/);
  assert.deepEqual(result.cases[0].control?.findings.map((f) => [f.line, f.hit]), [[2, true]]);
  assert.deepEqual(result.cases[0].usage, { inputTokens: 200, outputTokens: 20 });
  assert.equal(result.summary.control?.all.flagged, 1);
  assert.equal(result.summary.control?.all.netRecall, 0);
});

test('without control, no clean-fix call is made', async () => {
  const { provider: p, calls } = provider(() => hit);
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'default', logger: silentLogger });
  assert.equal(calls.length, 1);
  assert.equal(result.cases[0].control, undefined);
  assert.equal(result.summary.control, null);
});

test('an unreadable clean-fix answer leaves the fix unflagged with its files failed', async () => {
  let n = 0;
  const { provider: p } = provider(() => (n++ === 0 ? hit : 'not json'));
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'default', logger: silentLogger, control: true });
  assert.deepEqual(result.cases[0].control, { findings: [], failedFiles: ['demo/core.py'] });
});

test('a quota used up during the control drops that case so pairs stay whole', async () => {
  let n = 0;
  const p: ModelProvider = {
    async generate(request) {
      if (n++ === 3) throw new QuotaExhaustedError('tokens per day');
      return { text: hit, model: request.model, usage: null };
    },
  };
  const result = await runEval({ cases: [makeCase('a'), makeCase('b')], provider: p, model: 'm', prompt: 'default', logger: silentLogger, control: true });
  assert.equal(result.complete, false);
  assert.deepEqual(result.cases.map((c) => c.id), ['a']);
});

/** The reviewer flags line 2 on both versions; the verifier rejects it only when it can read the fixed code. */
function verifyingProvider(error?: Error) {
  const verifierPrompts: string[] = [];
  const p: ModelProvider = {
    async generate(request) {
      if (!request.system.startsWith('You are checking')) return { text: hit, model: request.model, usage: null };
      if (error) throw error;
      verifierPrompts.push(request.prompt);
      const first = !request.prompt.includes('Result of');
      const action = first ? 'need_search' : request.prompt.includes('demo/core.py:2: if x >= 0:') ? 'reject' : 'confirm';
      const text = JSON.stringify({ action, argument: first ? 'if x' : '', start_line: 1, reason: 'looked' });
      return { text, model: request.model, usage: { inputTokens: 5, outputTokens: 1 } };
    },
  };
  return { provider: p, verifierPrompts };
}

const snapshotFor = () => memorySnapshot({ 'demo/other.py': 'f(0)' });

test('with verify, rejected findings leave the score and each side reads its own version of the file', async () => {
  const { provider: p } = verifyingProvider();
  const result = await runEval({
    cases: [makeCase('a')], provider: p, model: 'm', prompt: 'focused', logger: silentLogger, control: true,
    verify: { mode: 'tools', snapshotFor },
  });
  assert.equal(result.verify, 'tools');
  const [c] = result.cases;
  // Buggy side: the file says `x > 0`, so both findings are confirmed.
  assert.deepEqual(c.findings.map((f) => f.line), [2, 9]);
  assert.deepEqual(c.rejected, []);
  // Clean side: the file says `x >= 0`, so they are rejected and recorded.
  assert.deepEqual(c.control!.findings, []);
  assert.deepEqual(c.control!.rejected!.map((f) => [f.line, f.hit, f.reason, f.calls]), [
    [2, true, 'looked', ['search_code if x']],
    [9, false, 'looked', ['search_code if x']],
  ]);
  assert.equal(result.summary.control!.all.netRecall, 1);
  assert.equal(result.cases[0].usage.inputTokens, 40);
});

test('without verify the result has no verify mode', async () => {
  const { provider: p, calls } = provider(() => hit);
  const result = await runEval({ cases: [makeCase('a')], provider: p, model: 'm', prompt: 'focused', logger: silentLogger });
  assert.equal(result.verify, undefined);
  assert.equal(calls.length, 1);
});

test('a quota hit while verifying stops the run without saving the case', async () => {
  const { provider: p } = verifyingProvider(new QuotaExhaustedError('daily'));
  const result = await runEval({
    cases: [makeCase('a')], provider: p, model: 'm', prompt: 'focused', logger: silentLogger,
    verify: { mode: 'tools', snapshotFor },
  });
  assert.equal(result.complete, false);
  assert.equal(result.cases.length, 0);
});
