import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REPO_CONFIG, parseRepoConfig } from './repoConfig.js';

test('no file -> defaults and no warnings', () => {
  assert.deepEqual(parseRepoConfig(null), { config: DEFAULT_REPO_CONFIG, warnings: [] });
  assert.deepEqual(parseRepoConfig(''), { config: DEFAULT_REPO_CONFIG, warnings: [] });
});

test('defaults keep every finding and post inline', () => {
  assert.deepEqual(DEFAULT_REPO_CONFIG, { ignore: [], rules: [], severityThreshold: 'suggestion', inlineComments: true });
});

test('a valid file is parsed', () => {
  const text = [
    'ignore:',
    '  - "docs/**"',
    '  - "**/*.sql"',
    'rules:',
    '  - Flag any SQL built with string concatenation.',
    'severity_threshold: warning',
    'inline_comments: false',
  ].join('\n');
  assert.deepEqual(parseRepoConfig(text), {
    config: {
      ignore: ['docs/**', '**/*.sql'],
      rules: ['Flag any SQL built with string concatenation.'],
      severityThreshold: 'warning',
      inlineComments: false,
    },
    warnings: [],
  });
});

test('a bad threshold is a warning and falls back to the default', () => {
  const { config, warnings } = parseRepoConfig('severity_threshold: high');
  assert.equal(config.severityThreshold, 'suggestion');
  assert.match(warnings[0], /severity_threshold/);
});

test('unknown keys and wrong types are warnings', () => {
  const { config, warnings } = parseRepoConfig('ignore: docs\nrules: [1, "ok"]\ninline_comments: "yes"\nmodel: gpt');
  assert.deepEqual(config.ignore, []);
  assert.deepEqual(config.rules, ['ok']);
  assert.equal(config.inlineComments, true);
  assert.equal(warnings.length, 4);
  assert.ok(warnings.some((w) => w.includes('model')));
});

test('too many or too long rules are cut with a warning', () => {
  const rules = Array.from({ length: 25 }, (_, i) => `  - rule ${i}`).join('\n');
  const long = `  - ${'x'.repeat(400)}`;
  const { config, warnings } = parseRepoConfig(`rules:\n${rules}\n${long}`);
  assert.equal(config.rules.length, 20);
  assert.ok(config.rules.every((rule) => rule.length <= 300));
  assert.ok(warnings.some((w) => /20 rules/.test(w)));
});

test('too many ignore globs are cut with a warning', () => {
  const globs = Array.from({ length: 60 }, (_, i) => `  - "g${i}/**"`).join('\n');
  const { config, warnings } = parseRepoConfig(`ignore:\n${globs}`);
  assert.equal(config.ignore.length, 50);
  assert.equal(warnings.length, 1);
});

test('not yaml, or not a mapping -> defaults and a warning', () => {
  for (const text of ['ignore: [unclosed', '- just\n- a list', 'plain words']) {
    const { config, warnings } = parseRepoConfig(text);
    assert.deepEqual(config, DEFAULT_REPO_CONFIG, text);
    assert.equal(warnings.length, 1, text);
  }
});
