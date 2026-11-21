import { App } from '@octokit/app';
import { formatDiff, buildLineMap, splitIssues } from './diffLines.js';
import { neutralizeMentions } from './safety.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import type { Github, LineMap, OctokitLike, PullRequestFile, PullRequestInfo, ReactionContent, ReviewIssue, ReviewResult } from './types.js';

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
    getPRFiles,
    postReviewComments: (octokit, owner, repo, pullNumber, commitId, review, lineMap) => (
      postReviewComments(octokit, owner, repo, pullNumber, commitId, review, lineMap, logger)
    ),
    canRead,
    installationIdFor,
  };
}
