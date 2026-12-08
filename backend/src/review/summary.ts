import { neutralizeMentions } from '../safety.js';
import type { Finding } from './engine.js';
import type { SkipReason } from './files.js';
import type { RunTrigger, Severity } from '../types.js';

/** First line of the summary comment; how the bot finds it again. */
export const SUMMARY_MARKER = '<!-- codebeacon:summary -->';

/** On every inline comment; how the feedback sync tells ours from the rest. */
export const FINDING_MARKER = '<!-- codebeacon:finding -->';

// GitHub caps comment bodies and check run summaries at 65 535 characters.
const MAX_BODY = 60_000;

export interface SummaryInput {
  headSha: string;
  /** Set for an incremental review: what the new commits were compared against. */
  baseSha: string | null;
  trigger: RunTrigger;
  fileSummaries: Array<{ filename: string; summary: string }>;
  /** New findings from this run (after the threshold and repeat filters). */
  issues: Finding[];
  /** The subset that could not go inline, listed in full here. */
  notInline: Finding[];
  repeats: number;
  /** Dropped because the second check (REVIEW_VERIFY) could not confirm them. */
  unconfirmed: number;
  belowThreshold: number;
  failedFiles: string[];
  skipped: Array<{ filename: string; reason: SkipReason }>;
  overCap: string[];
  maxFiles: number;
  configWarnings: string[];
  checkRunUrl: string | null;
}

export type AnnotationLevel = 'notice' | 'warning' | 'failure';

export interface Annotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: AnnotationLevel;
  title: string;
  message: string;
}

export interface CheckRunOutput {
  conclusion: 'success' | 'neutral';
  output: { title: string; summary: string; annotations: Annotation[] };
}

const short = (sha: string) => sha.slice(0, 7);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const SEVERITIES: Severity[] = ['critical', 'warning', 'suggestion'];

function counts(issues: Finding[]): string {
  return SEVERITIES.map((sev) => `${issues.filter((i) => i.severity === sev).length} ${sev}`).join(', ');
}

function bullet(issue: Finding): string {
  const where = issue.line > 0 ? `${issue.file}:${issue.line}` : issue.file;
  return `- **[${issue.severity.toUpperCase()}]** \`${where}\` ${issue.message.replace(/\s+/g, ' ')}`;
}

function scope(input: SummaryInput): string {
  const what = input.baseSha
    ? `Incremental review of \`${short(input.headSha)}\`: changes since \`${short(input.baseSha)}\``
    : `Full review of \`${short(input.headSha)}\``;
  return input.trigger === 'comment' ? `${what}, requested in a comment.` : `${what}.`;
}

const REASONS: Record<SkipReason, string> = {
  removed: 'deleted',
  binary: 'binary or too large to diff',
  lockfile: 'lockfile',
  generated: 'generated',
  vendored: 'vendored',
  ignored: 'ignored by .codebeacon.yml',
};

function notReviewed(input: SummaryInput): string[] {
  return [
    ...input.skipped.map((s) => `- \`${s.filename}\` (${REASONS[s.reason]})`),
    ...input.failedFiles.map((f) => `- \`${f}\` (the model's answer could not be read)`),
    ...input.overCap.map((f) => `- \`${f}\` (over the ${input.maxFiles} file limit)`),
  ];
}

function cap(text: string): string {
  return text.length <= MAX_BODY ? text : `${text.slice(0, MAX_BODY)}\n\n_(cut to fit GitHub's size limit)_`;
}

/**
 * The one summary comment on the PR, rewritten by every run. It shows the
 * latest review; earlier findings stay where they were posted inline.
 */
export function summaryComment(input: SummaryInput): string {
  const lines = [SUMMARY_MARKER, '### CodeBeacon review', '', scope(input), ''];

  if (input.issues.length) {
    lines.push(`**New findings:** ${counts(input.issues)}.`);
  } else {
    lines.push('No new problems found.');
  }

  if (input.fileSummaries.length) {
    lines.push('', '**What changed**', ...input.fileSummaries.map((f) => `- \`${f.filename}\`: ${f.summary || 'reviewed'}`));
  }

  if (input.notInline.length) {
    lines.push('', '**Findings not attached to a changed line**', ...input.notInline.map(bullet));
  }

  const notes: string[] = [];
  if (input.repeats) notes.push(`${plural(input.repeats, 'finding')} already reported earlier were not repeated.`);
  if (input.unconfirmed) {
    notes.push(`${plural(input.unconfirmed, 'finding')} ${input.unconfirmed === 1 ? 'was' : 'were'} dropped because a second check could not confirm ${input.unconfirmed === 1 ? 'it' : 'them'}.`);
  }
  if (input.belowThreshold) notes.push(`${plural(input.belowThreshold, 'finding')} below the severity threshold were dropped.`);
  if (notes.length) lines.push('', `<sub>${notes.join(' ')}</sub>`);

  const skipped = notReviewed(input);
  if (skipped.length) {
    lines.push('', `<details><summary>Not reviewed (${skipped.length})</summary>`, '', ...skipped, '', '</details>');
  }

  if (input.configWarnings.length) {
    lines.push('', '**.codebeacon.yml problems** (defaults used for these):', ...input.configWarnings.map((w) => `- ${w}`));
  }

  if (input.checkRunUrl) lines.push('', `[Check run details](${input.checkRunUrl})`);
  lines.push('', '<sub>This comment is updated on every push. Findings are informational; CodeBeacon never approves or blocks a pull request.</sub>');

  return cap(neutralizeMentions(lines.join('\n')));
}

const LEVEL: Record<Severity, AnnotationLevel> = { critical: 'failure', warning: 'warning', suggestion: 'notice' };

/**
 * The check run result. The conclusion is `success` or `neutral`, never
 * `failure`: a model reading author-written code must not be able to block a
 * merge, even through a required status check. Annotation levels only pick
 * the colour.
 */
export function checkRunOutput(input: SummaryInput, annotate: Finding[]): CheckRunOutput {
  const annotations = annotate
    .filter((issue) => issue.line > 0)
    .map((issue) => ({
      path: issue.file,
      start_line: issue.line,
      end_line: issue.line,
      annotation_level: LEVEL[issue.severity],
      title: issue.severity.toUpperCase(),
      message: neutralizeMentions(issue.message),
    }));

  const summaryLines = [scope(input), ''];
  summaryLines.push(input.issues.length ? `New findings: ${counts(input.issues)}.` : 'No new problems found.');
  if (input.fileSummaries.length) {
    summaryLines.push('', ...input.fileSummaries.map((f) => `- \`${f.filename}\`: ${f.summary || 'reviewed'}`));
  }
  const skipped = notReviewed(input);
  if (skipped.length) summaryLines.push('', `Not reviewed: ${skipped.length} file(s), see the PR summary comment.`);

  return {
    conclusion: input.issues.length ? 'neutral' : 'success',
    output: {
      title: input.issues.length ? plural(input.issues.length, 'new finding') : 'No new findings',
      summary: cap(neutralizeMentions(summaryLines.join('\n'))),
      annotations,
    },
  };
}
