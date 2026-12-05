import test from 'node:test';
import assert from 'node:assert/strict';
import { SUMMARY_MARKER, checkRunOutput, summaryComment, type SummaryInput } from './summary.js';
import type { Finding } from './engine.js';

const finding = (over: Partial<Finding> = {}): Finding => ({
  file: 'src/a.ts', line: 3, severity: 'warning', message: 'Missing await.', fingerprint: 'f', ...over,
});

const input = (over: Partial<SummaryInput> = {}): SummaryInput => ({
  headSha: 'abcdef1234567890',
  baseSha: null,
  trigger: 'push',
  fileSummaries: [{ filename: 'src/a.ts', summary: 'Adds caching.' }],
  issues: [],
  notInline: [],
  repeats: 0,
  unconfirmed: 0,
  belowThreshold: 0,
  failedFiles: [],
  skipped: [],
  overCap: [],
  maxFiles: 25,
  configWarnings: [],
  checkRunUrl: null,
  ...over,
});

test('the summary starts with the marker the bot finds it by', () => {
  assert.ok(summaryComment(input()).startsWith(`${SUMMARY_MARKER}\n`));
});

test('a full review names the commit; no findings says so', () => {
  const text = summaryComment(input());
  assert.match(text, /Full review of `abcdef1`/);
  assert.match(text, /No new problems found/);
  assert.match(text, /`src\/a\.ts`: Adds caching\./);
});

test('an incremental review names the base commit; a comment run says it was requested', () => {
  assert.match(summaryComment(input({ baseSha: '9999999aaaa' })), /changes since `9999999`/);
  assert.match(summaryComment(input({ trigger: 'comment' })), /requested in a comment/);
});

test('counts, findings that are not inline, repeats and threshold drops are listed', () => {
  const issues = [finding({ severity: 'critical' }), finding(), finding({ severity: 'suggestion', line: 0, file: 'b.ts' })];
  const text = summaryComment(input({ issues, notInline: [issues[2]], repeats: 2, belowThreshold: 1 }));
  assert.match(text, /1 critical, 1 warning, 1 suggestion/);
  assert.match(text, /\*\*\[SUGGESTION\]\*\* `b\.ts` Missing await\./);
  assert.match(text, /2 findings already reported earlier were not repeated/);
  assert.match(text, /1 finding below the severity threshold/);
});

test('findings the second check could not confirm are counted, not listed', () => {
  const text = summaryComment(input({ unconfirmed: 2 }));
  assert.match(text, /2 findings were dropped because a second check could not confirm them/);
  assert.doesNotMatch(summaryComment(input()), /second check/);
});

test('files that were not reviewed are listed with the reason', () => {
  const text = summaryComment(input({
    skipped: [{ filename: 'package-lock.json', reason: 'lockfile' }],
    failedFiles: ['weird.ts'],
    overCap: ['z.ts'],
    maxFiles: 25,
  }));
  assert.match(text, /Not reviewed \(3\)/);
  assert.match(text, /`package-lock\.json` \(lockfile\)/);
  assert.match(text, /`weird\.ts` \(the model's answer could not be read\)/);
  assert.match(text, /`z\.ts` \(over the 25 file limit\)/);
});

test('config warnings and the check run link are shown', () => {
  const text = summaryComment(input({ configWarnings: ['unknown setting "x" ignored'], checkRunUrl: 'https://github.com/acme/api/runs/5' }));
  assert.match(text, /unknown setting "x" ignored/);
  assert.match(text, /\(https:\/\/github\.com\/acme\/api\/runs\/5\)/);
});

test('model text cannot ping people from the summary', () => {
  const text = summaryComment(input({ fileSummaries: [{ filename: 'a.ts', summary: 'cc @octocat' }] }));
  assert.ok(!text.includes('@octocat'));
});

test('check run output: annotation levels, skipped line-less findings, success or neutral', () => {
  const annotate = [finding({ severity: 'critical' }), finding({ severity: 'suggestion' }), finding({ line: 0 })];
  const out = checkRunOutput(input({ issues: annotate }), annotate);
  assert.equal(out.conclusion, 'neutral');
  assert.equal(out.output.title, '3 new findings');
  assert.deepEqual(out.output.annotations.map((a) => a.annotation_level), ['failure', 'notice']);
  assert.deepEqual(out.output.annotations[0], {
    path: 'src/a.ts', start_line: 3, end_line: 3, annotation_level: 'failure', title: 'CRITICAL', message: 'Missing await.',
  });
  const clean = checkRunOutput(input(), []);
  assert.equal(clean.conclusion, 'success');
  assert.equal(clean.output.title, 'No new findings');
});
