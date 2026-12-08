import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ControlMetrics, Metrics } from './score.js';
import type { RunResult, VerifyMode } from './run.js';

const START = '<!-- eval:start -->';
const END = '<!-- eval:end -->';

function pct(part: number, whole: number, ratio: number | null): string {
  return ratio === null ? 'n/a' : `${Math.round(ratio * 100)}% (${part}/${whole})`;
}

function fp(m: Metrics): string {
  return m.falsePositivesPerCase === null ? 'n/a' : m.falsePositivesPerCase.toFixed(1);
}

function label({ prompt, verify }: Pick<RunResult, 'prompt' | 'verify'>): string {
  if (!verify) return prompt;
  return `${prompt} + ${verify === 'tools' ? 'verify with tools' : 'verify'}`;
}

function k(tokens: number): string {
  return `${(tokens / 1000).toFixed(1)}k`;
}

/**
 * One row per model and prompt. Runs with the clean-fix control rank by net
 * recall (bug caught, fix left alone), then recall, then precision.
 */
export function markdownTable(results: RunResult[]): string {
  const rank = (r: RunResult) => [r.summary.control?.all.netRecall ?? -1, r.summary.all.recall ?? -1, r.summary.all.precision ?? -1];
  const sorted = [...results].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
  const rows = [
    '| Model | Prompt | Cases | Recall | Clean fix flagged | Net recall | Precision | FP / case | Recall (warning+) | Clean fix flagged (warning+) | Net recall (warning+) | Unreadable files | Tokens in / out |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of sorted) {
    const { all, strict, cases, failedFiles, usage, control } = r.summary;
    const n = control?.cases ?? 0;
    const flagged = (m: ControlMetrics | undefined) => (m ? pct(m.flagged, n, m.flaggedRate) : 'n/a');
    const net = (m: ControlMetrics | undefined) => (m ? pct(m.netCaught, n, m.netRecall) : 'n/a');
    rows.push(
      `| \`${r.model}\` | ${label(r)} | ${cases}${r.complete ? '' : ' (incomplete)'} | ` +
        `${pct(all.caught, cases, all.recall)} | ${flagged(control?.all)} | ${net(control?.all)} | ` +
        `${pct(all.hits, all.findings, all.precision)} | ${fp(all)} | ` +
        `${pct(strict.caught, cases, strict.recall)} | ${flagged(control?.strict)} | ${net(control?.strict)} | ` +
        `${failedFiles} | ${k(usage.inputTokens)} / ${k(usage.outputTokens)} |`,
    );
  }
  return rows.join('\n');
}

export function resultFileName(model: string, prompt: string, verify?: VerifyMode): string {
  const suffix = verify ? `__verify-${verify}` : '';
  return `${model.replace(/[^A-Za-z0-9.-]+/g, '_')}__${prompt}${suffix}.json`;
}

/** A newer run of the same model and prompt replaces the older file. */
export function writeResult(dir: string, result: RunResult): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, resultFileName(result.model, result.prompt, result.verify));
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  return file;
}

/** Every saved run except the smoke baseline. */
export function readResults(dir: string): RunResult[] {
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json') && n !== 'smoke.json')
    .sort()
    .map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as RunResult);
}

/** The README keeps the results table between two HTML comments. */
export function replaceBetweenMarkers(doc: string, content: string): string {
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  if (start === -1 || end === -1 || end < start) throw new Error(`README needs ${START} and ${END} markers`);
  return `${doc.slice(0, start + START.length)}\n${content}\n${doc.slice(end)}`;
}

/**
 * Differences between a replayed smoke run and its saved baseline: the
 * summary and, per case, where each finding landed and whether it hit.
 */
export function compareRuns(expected: RunResult, actual: RunResult): string[] {
  const problems: string[] = [];
  const mark = (f: RunResult['cases'][number]['findings'][number]) => `${f.file}:${f.line}:${f.severity}:${f.hit ? 'hit' : 'miss'}`;
  const shape = (r: RunResult) => r.cases.map((c) => ({
    id: c.id,
    error: c.error ?? null,
    failedFiles: c.failedFiles,
    findings: c.findings.map(mark),
    control: c.control ? { error: c.control.error ?? null, failedFiles: c.control.failedFiles, findings: c.control.findings.map(mark) } : null,
  }));
  const e = shape(expected);
  const a = shape(actual);
  if (expected.model !== actual.model || expected.prompt !== actual.prompt) {
    problems.push(`baseline is ${expected.model}/${expected.prompt}, run is ${actual.model}/${actual.prompt}`);
  }
  const ids = new Set([...e.map((c) => c.id), ...a.map((c) => c.id)]);
  for (const id of ids) {
    const ec = JSON.stringify(e.find((c) => c.id === id) ?? null);
    const ac = JSON.stringify(a.find((c) => c.id === id) ?? null);
    if (ec !== ac) problems.push(`${id}: expected ${ec}, got ${ac}`);
  }
  if (JSON.stringify(expected.summary) !== JSON.stringify(actual.summary)) problems.push('summary differs');
  return problems;
}
