import { App } from '@octokit/app';
import { formatDiff, buildLineMap, splitIssues } from './diffLines.js';
import { neutralizeMentions } from './safety.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import { SUMMARY_MARKER } from './review/summary.js';
import type {
  CheckRunResult, Github, InlineComment, InlineOutcome, LineMap, OctokitLike, PullRequestFile, PullRequestInfo,
  ReactionContent, ReviewIssue, ReviewResult,
} from './types.js';

export async function getPRFiles(octokit: OctokitLike, owner: string, repo: string, pullNumber: number) {
  const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/files';
  const params = { owner, repo, pull_number: pullNumber, per_page: 100 };
  const files: PullRequestFile[] = typeof octokit.paginate === 'function'
    ? await octokit.paginate(route, params)
    : (await octokit.request(route, params)).data;
  return {
    text: formatDiff(files),
    lineMap: buildLineMap(files),
  };
}

export async function getPullRequest(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<PullRequestInfo> {
  const { data } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', { owner, repo, pull_number: pullNumber });
  return {
    number: data.number,
    title: data.title ?? '',
    state: data.state === 'open' ? 'open' : 'closed',
    draft: Boolean(data.draft),
    headSha: data.head.sha,
    baseSha: data.base.sha,
    author: data.user?.login ?? 'unknown',
    authorId: data.user?.id ?? null,
  };
}

export async function addReaction(octokit: OctokitLike, owner: string, repo: string, commentId: number, content: ReactionContent) {
  await octokit.request('POST /repos/{owner}/{repo}/issues/comments/{comment_id}/reactions', {
    owner, repo, comment_id: commentId, content,
  });
}

const CHECK_RUN_NAME = 'CodeBeacon review';
const ANNOTATIONS_PER_REQUEST = 50; // GitHub's limit per check run update

const statusOf = (error: unknown) => (error as { status?: number })?.status;

export const runMarker = (runId: string) => `<!-- codebeacon:run:${runId} -->`;

export async function startCheckRun(octokit: OctokitLike, owner: string, repo: string, headSha: string): Promise<bigint | null> {
  try {
    const { data } = await octokit.request('POST /repos/{owner}/{repo}/check-runs', {
      owner, repo, name: CHECK_RUN_NAME, head_sha: headSha, status: 'in_progress', started_at: new Date().toISOString(),
    });
    return BigInt(data.id);
  } catch (error) {
    // Installed before the app asked for checks:write; publish without one.
    if (statusOf(error) === 403) return null;
    throw error;
  }
}

/**
 * Complete the check run. GitHub appends annotations on every update, so a
 * run that is already completed (a retry after this step succeeded) is left
 * alone instead of getting its annotations twice.
 */
export async function finishCheckRun(
  octokit: OctokitLike, owner: string, repo: string, id: bigint, { conclusion, output }: CheckRunResult,
): Promise<'finished' | 'already_finished'> {
  const checkRunId = String(id);
  const { data: current } = await octokit.request('GET /repos/{owner}/{repo}/check-runs/{check_run_id}', { owner, repo, check_run_id: checkRunId });
  if (current.status === 'completed') return 'already_finished';

  const batches: CheckRunResult['output']['annotations'][] = [];
  for (let i = 0; i < output.annotations.length; i += ANNOTATIONS_PER_REQUEST) {
    batches.push(output.annotations.slice(i, i + ANNOTATIONS_PER_REQUEST));
  }
  if (batches.length === 0) batches.push([]);

  for (const [index, annotations] of batches.entries()) {
    await octokit.request('PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}', {
      owner,
      repo,
      check_run_id: checkRunId,
      ...(index === 0 ? { status: 'completed', conclusion, completed_at: new Date().toISOString() } : {}),
      output: { title: output.title, summary: output.summary, annotations },
    });
  }
  return 'finished';
}

/**
 * Edit the PR's one summary comment, or create it. The stored id is tried
 * first; if it's unknown or the comment was deleted, an existing bot comment
 * with the marker is reused, so a lost id never leads to a second comment.
 */
export async function upsertSummaryComment(
  octokit: OctokitLike, owner: string, repo: string, pullNumber: number, rawBody: string, knownId: bigint | null,
): Promise<bigint> {
  const body = neutralizeMentions(rawBody);
  const edit = (id: bigint | number) => octokit.request('PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}', {
    owner, repo, comment_id: String(id), body,
  });

  if (knownId !== null) {
    try {
      await edit(knownId);
      return knownId;
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
  }

  const route = 'GET /repos/{owner}/{repo}/issues/{issue_number}/comments';
  const params = { owner, repo, issue_number: pullNumber, per_page: 100 };
  const comments: Array<{ id: number; body?: string; user?: { type?: string } }> = typeof octokit.paginate === 'function'
    ? await octokit.paginate(route, params)
    : (await octokit.request(route, params)).data;
  const mine = comments.find((c) => c.user?.type === 'Bot' && c.body?.startsWith(SUMMARY_MARKER));
  if (mine) {
    await edit(mine.id);
    return BigInt(mine.id);
  }

  const { data } = await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
    owner, repo, issue_number: pullNumber, body,
  });
  return BigInt(data.id);
}

/**
 * Post this run's inline findings as one COMMENT review. The body carries a
 * marker with the run id, and existing reviews are checked for it first, so
 * a retry after GitHub accepted the review never posts it again. A 422 means
 * GitHub refused a line; the caller moves those findings to the summary.
 */
export async function postInlineReview(
  octokit: OctokitLike, owner: string, repo: string, pullNumber: number,
  { commitId, runId, comments }: { commitId: string; runId: string; comments: InlineComment[] },
): Promise<InlineOutcome> {
  if (comments.length === 0) return 'none';
  const marker = runMarker(runId);

  const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews';
  const params = { owner, repo, pull_number: pullNumber, per_page: 100 };
  const reviews: Array<{ body?: string }> = typeof octokit.paginate === 'function'
    ? await octokit.paginate(route, params)
    : (await octokit.request(route, params)).data;
  if (reviews.some((r) => r.body?.includes(marker))) return 'already_posted';

  try {
    await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews', {
      owner,
      repo,
      pull_number: pullNumber,
      commit_id: commitId,
      event: 'COMMENT',
      body: `${marker}\nCodeBeacon left ${comments.length === 1 ? '1 comment' : `${comments.length} comments`} on this push. See the summary comment for the overview.`,
      comments: comments.map((c) => ({ path: c.path, line: c.line, body: neutralizeMentions(c.body) })),
    });
    return 'posted';
  } catch (error) {
    if (statusOf(error) === 422) return 'rejected';
    throw error;
  }
}

function escapeMd(value: unknown): string {
  return String(value || '').replace(/\|/g, '\\|');
}

function issueBullet(issue: ReviewIssue): string {
  const severity = String(issue.severity || 'suggestion').toUpperCase();
  const where = issue.file ? `\`${issue.file}:${issue.line || '?'}\`` : 'general';
  return `- **[${severity}]** ${where} ${escapeMd(issue.message)}`;
}

async function postIssueComment(octokit: OctokitLike, owner: string, repo: string, pullNumber: number, body: string) {
  await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
    owner,
    repo,
    issue_number: pullNumber,
    body: neutralizeMentions(body),
  });
}

/**
 * Post a summary and inline comments. Findings whose line is not in the diff
 * stay in the summary so one bad line number cannot drop the whole review.
 *
 * The review is always a COMMENT: the verdict comes from a model reading
 * author-controlled text, so it must never approve or block a merge.
 */
export async function postReviewComments(
  octokit: OctokitLike,
  owner: string,
  repo: string,
  pullNumber: number,
  commitId: string,
  reviewData: ReviewResult,
  lineMap: LineMap,
  logger: Logger,
): Promise<void> {
  const { inline, unmet } = splitIssues(reviewData.issues, lineMap);
  const unmetNote = unmet.length
    ? `\n\n**Could not attach these to a changed line:**\n${unmet.map(issueBullet).join('\n')}`
    : '';

  if (reviewData.summary) {
    await postIssueComment(
      octokit,
      owner,
      repo,
      pullNumber,
      `### AI Code Review Summary\n**Verdict:** ${reviewData.verdict}\n\n${reviewData.summary}${unmetNote}`
    );
  }

  if (inline.length === 0) return;

  const comments = inline.map((issue) => ({
    path: issue.file,
    line: issue.line,
    body: neutralizeMentions(`**[${String(issue.severity || 'suggestion').toUpperCase()}]** ${issue.message}`),
  }));

  try {
    await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews', {
      owner,
      repo,
      pull_number: pullNumber,
      commit_id: commitId,
      event: 'COMMENT',
      comments,
    });
  } catch (err) {
    logger.warn({ err }, 'inline review rejected by github; posting findings as a comment');
    await postIssueComment(
      octokit,
      owner,
      repo,
      pullNumber,
      `Inline comments could not be posted on this commit. Findings:\n\n${inline.map(issueBullet).join('\n')}`
    );
  }
}

function splitRepo(repoFullName: string): { owner: string; repo: string } {
  const [owner, repo] = String(repoFullName).split('/');
  return { owner, repo };
}

/** The parts of @octokit/app's App we use; tests pass a fake. */
export interface GithubAppLike {
  getInstallationOctokit(installationId: number): Promise<OctokitLike>;
  octokit: OctokitLike;
}

/**
 * Everything that talks to GitHub as our app. `app` can be injected in tests.
 */
export function createGithub(
  { githubAppId, githubPrivateKey }: Pick<Config, 'githubAppId' | 'githubPrivateKey'>,
  { logger, app }: { logger: Logger; app?: GithubAppLike },
): Github {
  const githubApp: GithubAppLike = app
    ?? (new App({ appId: githubAppId, privateKey: githubPrivateKey }) as unknown as GithubAppLike);

  async function getOctokit(installationId: number) {
    return githubApp.getInstallationOctokit(installationId);
  }

  // Uses the installation token, so it works for any user without needing
  // their own GitHub token. GitHub answers admin/write/read/none.
  async function canRead(installationId: number, repoFullName: string, login: string) {
    const octokit = await getOctokit(installationId);
    try {
      const { data } = await octokit.request(
        'GET /repos/{owner}/{repo}/collaborators/{username}/permission',
        { ...splitRepo(repoFullName), username: login }
      );
      return data.permission !== 'none';
    } catch (error) {
      if ((error as { status?: number }).status === 404) return false;
      throw error;
    }
  }

  async function installationIdFor(repoFullName: string) {
    try {
      const { data } = await githubApp.octokit.request(
        'GET /repos/{owner}/{repo}/installation',
        splitRepo(repoFullName)
      );
      return data.id as number;
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  }

  return {
    getOctokit,
    getPullRequest,
    addReaction,
    startCheckRun,
    finishCheckRun,
    upsertSummaryComment,
    postInlineReview,
    getPRFiles,
    postReviewComments: (octokit, owner, repo, pullNumber, commitId, review, lineMap) => (
      postReviewComments(octokit, owner, repo, pullNumber, commitId, review, lineMap, logger)
    ),
    canRead,
    installationIdFor,
  };
}
