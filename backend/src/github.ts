import { App } from '@octokit/app';
import { CONFIG_PATH } from './review/repoConfig.js';
import { neutralizeMentions } from './safety.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import { SUMMARY_MARKER } from './review/summary.js';
import type {
  CheckRunResult, CompareResult, Github, InlineComment, InlineOutcome, OctokitLike, PullRequestFile, PullRequestInfo,
  ReactionContent,
} from './types.js';

const COMPARE_FILE_LIMIT = 300;
const MAX_CONTENT_BYTES = 1024 * 1024;

type RawFile = { filename: string; status?: string; patch?: string; additions?: number; deletions?: number };
const toFile = (f: RawFile): PullRequestFile => ({
  filename: f.filename, status: f.status, patch: f.patch, additions: f.additions, deletions: f.deletions,
});

export async function listPullRequestFiles(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<PullRequestFile[]> {
  const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/files';
  const params = { owner, repo, pull_number: pullNumber, per_page: 100 };
  const files: RawFile[] = typeof octokit.paginate === 'function'
    ? await octokit.paginate(route, params)
    : (await octokit.request(route, params)).data;
  return files.map(toFile);
}

export async function compareCommits(octokit: OctokitLike, owner: string, repo: string, base: string, head: string): Promise<CompareResult | null> {
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/compare/{basehead}', {
      owner, repo, basehead: `${base}...${head}`, per_page: COMPARE_FILE_LIMIT,
    });
    const files: RawFile[] = data.files ?? [];
    return { status: data.status, files: files.map(toFile), truncated: files.length >= COMPARE_FILE_LIMIT };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

export async function getFileContent(octokit: OctokitLike, owner: string, repo: string, path: string, ref: string): Promise<string | null> {
  try {
    const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path, ref });
    if (Array.isArray(data) || data.type !== 'file' || data.encoding !== 'base64' || data.size > MAX_CONTENT_BYTES) return null;
    const text = Buffer.from(String(data.content), 'base64').toString('utf8');
    return text.includes('\u0000') ? null : text;
  } catch (error) {
    const status = (error as { status?: number }).status;
    // 404: not at this ref. 403: the installation lacks contents:read.
    if (status === 404 || status === 403) return null;
    throw error;
  }
}

export async function getRepoConfigText(octokit: OctokitLike, owner: string, repo: string, ref: string): Promise<string | null> {
  return getFileContent(octokit, owner, repo, CONFIG_PATH, ref);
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
  // logger is accepted for symmetry with the other factories; nothing here logs today.
  { app }: { logger: Logger; app?: GithubAppLike },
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
    listPullRequestFiles,
    compareCommits,
    getFileContent,
    getRepoConfigText,
    canRead,
    installationIdFor,
  };
}
