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
}

/** Run `fn` over `items`, at most `limit` at a time; the first error rejects. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  async function lane() {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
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
  const { files, contentFor, prTitle, repoConfig, earlier, reviewer, concurrency, contextMaxChars } = input;

  const outcomes = await mapLimit(files, concurrency, async (file): Promise<FileOutcome> => {
    const patch = file.patch ?? '';
    const content = await contentFor(file.filename);
    const contentLines = content?.split('\n');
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

  return {
    fileSummaries: reviewed.map((o) => ({ filename: o.filename, summary: o.summary })),
    issues: fresh,
    repeats: kept.length - fresh.length,
    belowThreshold: all.length - kept.length,
    failedFiles,
  };
}
