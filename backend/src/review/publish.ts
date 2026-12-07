import { splitIssues } from '../diffLines.js';
import { checkRunOutput, FINDING_MARKER, summaryComment, type SummaryInput } from './summary.js';
import type { EngineResult, Finding } from './engine.js';
import type { FileSelection } from './files.js';
import type { RepoConfig } from './repoConfig.js';
import type { Logger } from '../logger.js';
import type { Github, LineMap, OctokitLike, ReviewRun, Store } from '../types.js';

export type PublishGithub = Pick<Github, 'postInlineReview' | 'finishCheckRun' | 'upsertSummaryComment'>;

export interface PublishInput {
  run: Pick<ReviewRun, 'id' | 'repoName' | 'prNumber' | 'commitSha' | 'trigger' | 'checkRunId'>;
  octokit: OctokitLike;
  baseSha: string | null;
  result: EngineResult;
  selection: Omit<FileSelection, 'review'>;
  maxFiles: number;
  repoConfig: Pick<RepoConfig, 'inlineComments'>;
  configWarnings: string[];
  /** Lines GitHub accepts review comments on, from the PR's diff at the head commit. */
  lineMap: LineMap;
}

const checkRunUrl = (repoName: string, id: bigint) => `https://github.com/${repoName}/runs/${id}`;

/**
 * Put a finished review on GitHub. Every step can be repeated safely, which
 * matters because the queue retries a run whose later step failed:
 * 1. inline review (skipped if this run's marker is already on the PR);
 * 2. check run completion (skipped if it's already completed);
 * 3. the summary comment (edited in place, never a second one).
 */
export async function publishReview(
  { github, store, logger }: { github: PublishGithub; store: Pick<Store, 'getSummaryCommentId' | 'setSummaryCommentId'>; logger: Logger },
  { run, octokit, baseSha, result, selection, maxFiles, repoConfig, configWarnings, lineMap }: PublishInput,
): Promise<{ summaryCommentId: bigint; inline: number }> {
  const [owner, repo] = run.repoName.split('/');

  let inline: Finding[] = [];
  let notInline: Finding[] = result.issues;
  if (repoConfig.inlineComments) {
    ({ inline, unmet: notInline } = splitIssues(result.issues, lineMap));
  }

  const outcome = await github.postInlineReview(octokit, owner, repo, run.prNumber, {
    commitId: run.commitSha,
    runId: run.id,
    comments: inline.map((issue) => ({
      path: issue.file, line: issue.line, body: `**[${issue.severity.toUpperCase()}]** ${issue.message}\n\n${FINDING_MARKER}`,
    })),
  });
  if (outcome === 'rejected') {
    logger.warn({ comments: inline.length }, 'github rejected the inline review; findings go to the summary');
    notInline = result.issues;
    inline = [];
  }

  const summary: SummaryInput = {
    headSha: run.commitSha,
    baseSha,
    trigger: run.trigger,
    fileSummaries: result.fileSummaries,
    issues: result.issues,
    notInline,
    repeats: result.repeats,
    unconfirmed: result.rejected.length,
    belowThreshold: result.belowThreshold,
    failedFiles: result.failedFiles,
    skipped: selection.skipped,
    overCap: selection.overCap,
    maxFiles,
    configWarnings,
    checkRunUrl: run.checkRunId ? checkRunUrl(run.repoName, run.checkRunId) : null,
  };

  if (run.checkRunId) {
    await github.finishCheckRun(octokit, owner, repo, run.checkRunId, checkRunOutput(summary, notInline));
  }

  const knownId = await store.getSummaryCommentId(run.repoName, run.prNumber);
  const summaryCommentId = await github.upsertSummaryComment(octokit, owner, repo, run.prNumber, summaryComment(summary), knownId);
  if (summaryCommentId !== knownId) await store.setSummaryCommentId(run.repoName, run.prNumber, summaryCommentId);

  return { summaryCommentId, inline: inline.length };
}
