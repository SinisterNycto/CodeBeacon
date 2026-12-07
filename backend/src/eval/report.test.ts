import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownTable, readResults, replaceBetweenMarkers, resultFileName, writeResult } from './report.js';
import { summarize } from './score.js';
import type { RunResult } from './run.js';

function result(model: string, prompt: RunResult['prompt'], hit: boolean): RunResult {
  const cases = [
    { id: 'a', findings: [{ file: 'f', line: 1, severity: 'warning' as const, message: 'm', hit }], failedFiles: [], usage: { inputTokens: 1500, outputTokens: 300 }, ms: 1 },
    { id: 'b', findings: [], failedFiles: ['g'], usage: { inputTokens: 500, outputTokens: 100 }, ms: 1 },
  ];
  return { model, prompt, complete: true, cases, summary: summarize(cases) };
}

test('the table has one row per model and prompt, best recall first', () => {
  const table = markdownTable([result('vendor/small:free', 'default', false), result('vendor/big:free', 'focused', true)]);
  const rows = table.split('\n');
  assert.match(rows[0], /^\| Model \| Prompt \| Cases \| Recall \| Clean fix flagged \| Net recall \| Precision \| FP \/ case \|/);
  assert.match(rows[2], /^\| `vendor\/big:free` \| focused \| 2 \| 50% \(1\/2\) \| n\/a \| n\/a \| 100% \(1\/1\) \| 0\.0 \|/);
  assert.match(rows[3], /^\| `vendor\/small:free` \| default \| 2 \| 0% \(0\/2\) \| n\/a \| n\/a \| 0% \(0\/1\) \| 0\.5 \|/);
  assert.match(rows[2], /\| 1 \| 2\.0k \/ 0\.4k \|$/);
});

test('n/a when there are no findings, and an incomplete run is marked', () => {
  const empty: RunResult = { model: 'm', prompt: 'default', complete: false, cases: [], summary: summarize([]) };
  assert.match(markdownTable([empty]), /\| `m` \| default \| 0 \(incomplete\) \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \|/);
});

test('results are written one file per model and prompt and read back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'results-'));
  assert.equal(resultFileName('vendor/model:free', 'checklist'), 'vendor_model_free__checklist.json');
  writeResult(dir, result('vendor/model:free', 'checklist', true));
  writeResult(dir, result('vendor/model:free', 'checklist', false));
  writeFileSync(join(dir, 'smoke.json'), '{}');
  const read = readResults(dir);
  assert.equal(read.length, 1);
  assert.equal(read[0].summary.all.hits, 0);
});

test('replaceBetweenMarkers swaps only the marked block', () => {
  const doc = 'intro\n<!-- eval:start -->\nold\n<!-- eval:end -->\noutro\n';
  assert.equal(replaceBetweenMarkers(doc, 'NEW'), 'intro\n<!-- eval:start -->\nNEW\n<!-- eval:end -->\noutro\n');
  assert.throws(() => replaceBetweenMarkers('no markers', 'x'), /markers/);
  const file = join(mkdtempSync(join(tmpdir(), 'readme-')), 'README.md');
  writeFileSync(file, doc);
  assert.ok(readFileSync(file, 'utf8').includes('old'));
});

test('compareRuns finds a moved finding and is quiet for identical runs', async () => {
  const { compareRuns } = await import('./report.js');
  const a = result('m', 'default', true);
  assert.deepEqual(compareRuns(a, result('m', 'default', true)), []);
  const problems = compareRuns(a, result('m', 'default', false));
  assert.ok(problems.some((p) => p.startsWith('a:')));
  assert.ok(problems.includes('summary differs'));
});

test('with the control, net recall ranks first and the clean-fix columns are filled', () => {
  const withControl = (model: string, flagged: boolean): RunResult => {
    const cases = [{
      id: 'a', findings: [{ file: 'f', line: 1, severity: 'warning' as const, message: 'm', hit: true }], failedFiles: [],
      usage: { inputTokens: 1, outputTokens: 1 }, ms: 1,
      control: { findings: flagged ? [{ file: 'f', line: 1, severity: 'warning' as const, message: 'm', hit: true }] : [], failedFiles: [] },
    }];
    return { model, prompt: 'default', complete: true, cases, summary: summarize(cases) };
  };
  const rows = markdownTable([withControl('flags-everything', true), withControl('careful', false)]).split('\n');
  assert.match(rows[2], /^\| `careful` \| default \| 1 \| 100% \(1\/1\) \| 0% \(0\/1\) \| 100% \(1\/1\) \|/);
  assert.match(rows[3], /^\| `flags-everything` \| default \| 1 \| 100% \(1\/1\) \| 100% \(1\/1\) \| 0% \(0\/1\) \|/);
});

test('compareRuns sees a change in the control findings', async () => {
  const { compareRuns } = await import('./report.js');
  const a = result('m', 'default', true);
  const b = result('m', 'default', true);
  b.cases[0] = { ...b.cases[0], control: { findings: [], failedFiles: ['f'] } };
  assert.ok(compareRuns(a, b).some((p) => p.startsWith('a:')));
});

test('a verify run has its own row label and result file', () => {
  const run = { ...result('vendor/m', 'focused', true), verify: 'tools' as const };
  assert.match(markdownTable([run]).split('\n')[2], /^\| `vendor\/m` \| focused \+ verify with tools \|/);
  assert.match(markdownTable([{ ...run, verify: 'no-tools' }]), /\| focused \+ verify \|/);
  assert.equal(resultFileName('vendor/m', 'focused', 'tools'), 'vendor_m__focused__verify-tools.json');
  const dir = mkdtempSync(join(tmpdir(), 'results-'));
  assert.ok(writeResult(dir, run).endsWith('vendor_m__focused__verify-tools.json'));
});
