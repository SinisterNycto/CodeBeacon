import { contextExcerpt, hunkRanges, numberPatch, patchLineText } from './context.js';
import { filterBySeverity, fingerprint, isRepeat, type KnownFinding } from './findings.js';
import { ReviewParseError } from '../errors.js';
import type { RepoConfig } from './repoConfig.js';
import type { PullRequestFile, ReviewIssue, Reviewer } from '../types.js';

export type Finding = ReviewIssue & { fingerprint: string };

export interface EngineInput {
  files: PullRequestFile[];
  /** Head version of a file, or null when it can't be read (no permission, too big). */
  contentFor: (filename: string) => Promise<string | null>;
  prTitle: string;
  repoConfig: Pick<RepoConfig, 'rules' | 'severityThreshold'>;
  earlier: KnownFinding[];
  reviewer: Pick<Reviewer, 'reviewFile'>;
  concurrency: number;
  /** Cap on the file context per call; small-TPM providers need a smaller one. Default 60 000. */
  contextMaxChars?: number;
  /** A second look at each finding about to be reported; false drops it. */
  verify?: (finding: Finding, about: FindingContext) => Promise<boolean>;
}

export interface FindingContext {
  numberedPatch: string;
  /** Numbered lines of the head version around the finding. */
  context: string | null;
}

export interface EngineResult {
  fileSummaries: Array<{ filename: string; summary: string }>;
  issues: Finding[];
  /** Dropped because an earlier run already reported them. */
  repeats: number;
  /** Dropped by the repo's severity threshold. */
  belowThreshold: number;
  /** The model's answer for these couldn't be read, even after a second try. */
  failedFiles: string[];
  /** Dropped by the verify step. */
  rejected: Finding[];
}

/**
 * Run `fn` over `items`, at most `limit` at a time. After an error nothing new
 * starts, and the first error rejects once the calls in flight have ended, so
 * every model call is over (and counted) when the caller hears about it.
 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const errors: unknown[] = [];
  async function lane() {
    while (!errors.length && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        errors.push(error);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (errors.length) throw errors[0];
  return results;
}

type FileOutcome =
  | { filename: string; ok: true; summary: string; issues: Finding[] }
  | { filename: string; ok: false };

/**
 * Review each file on its own and merge the results. Smaller prompts keep the
 * model's attention on one change at a time, and one bad answer costs one
 * file, not the whole review.
 */
export async function reviewFiles(input: EngineInput): Promise<EngineResult> {
  const { files, contentFor, prTitle, repoConfig, earlier, reviewer, concurrency, contextMaxChars, verify } = input;
  const about = new Map<string, { patch: string; content: string | null }>();

  const outcomes = await mapLimit(files, concurrency, async (file): Promise<FileOutcome> => {
    const patch = file.patch ?? '';
    const content = await contentFor(file.filename);
    const contentLines = content?.split('\n');
    about.set(file.filename, { patch, content });
    const patchLines = patchLineText(patch);
    try {
      const answer = await reviewer.reviewFile({
        filename: file.filename,
        status: file.status ?? 'modified',
        numberedPatch: numberPatch(patch),
        context: content === null ? null : contextExcerpt(content, hunkRanges(patch), contextMaxChars ? { maxChars: contextMaxChars } : {}),
        prTitle,
        rules: repoConfig.rules,
        earlier: earlier.filter((f) => f.file === file.filename).map(({ line, message }) => ({ line, message })),
      });
      const issues = answer.issues.map((issue) => {
        const lineText = contentLines?.[issue.line - 1] ?? patchLines.get(issue.line) ?? '';
        return { ...issue, file: file.filename, fingerprint: fingerprint(file.filename, lineText) };
      });
      return { filename: file.filename, ok: true, summary: answer.summary, issues };
    } catch (error) {
      if (error instanceof ReviewParseError) return { filename: file.filename, ok: false };
      throw error;
    }
  });

  const failedFiles = outcomes.filter((o) => !o.ok).map((o) => o.filename);
  if (files.length > 0 && failedFiles.length === files.length) {
    throw new ReviewParseError(`model output was unreadable for every file (${files.length})`);
  }

  const reviewed = outcomes.filter((o): o is Extract<FileOutcome, { ok: true }> => o.ok);
  const all = reviewed.flatMap((o) => o.issues);
  const kept = filterBySeverity(all, repoConfig.severityThreshold);
  const fresh = kept.filter((issue) => !isRepeat(issue, earlier));

  // One at a time: verifying is several model calls, and small rate limits
  // don't leave room for bursts.
  const issues: Finding[] = [];
  const rejected: Finding[] = [];
  for (const issue of fresh) {
    if (!verify) {
      issues.push(issue);
      continue;
    }
    const { patch, content } = about.get(issue.file)!;
    const context = content === null
      ? null
      : contextExcerpt(content, [[issue.line, issue.line]], { radius: 30, wholeFileUnder: 80, maxChars: 5000 });
    ((await verify(issue, { numberedPatch: numberPatch(patch), context })) ? issues : rejected).push(issue);
  }

  return {
    fileSummaries: reviewed.map((o) => ({ filename: o.filename, summary: o.summary })),
    issues,
    rejected,
    repeats: kept.length - fresh.length,
    belowThreshold: all.length - kept.length,
    failedFiles,
  };
}
