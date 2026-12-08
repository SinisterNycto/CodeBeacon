import { App } from '@octokit/app';
import { CONFIG_PATH } from './review/repoConfig.js';
import { neutralizeMentions } from './safety.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import { FINDING_MARKER, SUMMARY_MARKER } from './review/summary.js';
import type {
  CheckRunResult, CompareResult, FindingComment, Github, InlineComment, InlineOutcome, OctokitLike, PullRequestFile,
  PullRequestInfo, ReactionContent, Severity,
} from './types.js';

const COMPARE_FILE_LIMIT = 300;
const MAX_CONTENT_BYTES = 1024 * 1024;

type RawFile = { filename: string; status?: string; patch?: string; additions?: number; deletions?: number };
const toFile = (f: RawFile): PullRequestFile => ({
  filename: f.filename, status: f.status, patch: f.patch, additions: f.additions, deletions: f.deletions,
});

const PAGE_SIZE = 100;

/** Every item of a REST list. @octokit/app's client comes without a paginate helper. */
async function listAll<T>(octokit: OctokitLike, route: string, params: Record<string, unknown>): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page += 1) {
    const { data } = await octokit.request(route, { ...params, per_page: PAGE_SIZE, page });
    all.push(...(data as T[]));
    if (data.length < PAGE_SIZE) return all;
  }
}

export async function listPullRequestFiles(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<PullRequestFile[]> {
  const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/files';
  const files = await listAll<RawFile>(octokit, route, { owner, repo, pull_number: pullNumber });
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
  const comments = await listAll<{ id: number; body?: string; user?: { type?: string } }>(
    octokit, route, { owner, repo, issue_number: pullNumber },
  );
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
  const reviews = await listAll<{ body?: string }>(octokit, route, { owner, repo, pull_number: pullNumber });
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

// REST has no resolved state, so reactions and threads are read together here.
// Comment ids are past 32 bits: databaseId would overflow, fullDatabaseId is a string.
const REVIEW_THREADS_QUERY = `
  query($owner: String!, $repo: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved
            comments(first: 1) {
              nodes {
                fullDatabaseId path line originalLine body createdAt
                author { __typename }
                up: reactions(content: THUMBS_UP) { totalCount }
                down: reactions(content: THUMBS_DOWN) { totalCount }
              }
            }
          }
        }
      }
    }
  }`;

interface ThreadNode {
  isResolved: boolean;
  comments: {
    nodes: Array<{
      fullDatabaseId: string;
      path: string;
      line: number | null;
      originalLine: number | null;
      body: string;
      createdAt: string;
      author: { __typename: string } | null;
      up: { totalCount: number };
      down: { totalCount: number };
    }>;
  };
}

const SEVERITY_TAG = /^\*\*\[(CRITICAL|WARNING|SUGGESTION)\]\*\*/;

/** The finding a thread started with, if the thread is one of ours. */
function findingComment({ isResolved, comments }: ThreadNode): FindingComment | null {
  const first = comments.nodes[0];
  if (!first || first.author?.__typename !== 'Bot' || !first.body.includes(FINDING_MARKER)) return null;
  const severity = SEVERITY_TAG.exec(first.body)?.[1].toLowerCase() as Severity | undefined;
  if (!severity) return null;
  return {
    id: BigInt(first.fullDatabaseId),
    path: first.path,
    line: first.line ?? first.originalLine,
    severity,
    thumbsUp: first.up.totalCount,
    thumbsDown: first.down.totalCount,
    resolved: isResolved,
    createdAt: new Date(first.createdAt),
  };
}

export async function listFindingComments(
  octokit: OctokitLike, owner: string, repo: string, pullNumber: number,
): Promise<FindingComment[]> {
  const found: FindingComment[] = [];
  let after: string | null = null;
  do {
    const response: { data: any } = await octokit.request('POST /graphql', { // any: the shape of our own query
      query: REVIEW_THREADS_QUERY,
      variables: { owner, repo, number: pullNumber, after },
    });
    // GraphQL reports errors in a 200 response. Partial data must not be
    // mistaken for the whole list, or stored comments would be dropped.
    const { data, errors } = response.data;
    if (errors?.length) {
      const message = errors.map((e: { message?: string }) => e.message).join('; ');
      const limited = errors.some((e: { type?: string }) => e.type?.startsWith('RATE_LIMIT'));
      throw Object.assign(new Error(`github graphql: ${message}`), limited ? { status: 429 } : {});
    }
    const threads = data?.repository?.pullRequest?.reviewThreads;
    if (!threads) throw new Error('github graphql: no review threads in the answer');
    found.push(...(threads.nodes as ThreadNode[]).map(findingComment).filter((c) => c !== null));
    after = threads.pageInfo.hasNextPage ? threads.pageInfo.endCursor : null;
  } while (after !== null);
  return found;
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
    listFindingComments,
    compareCommits,
    getFileContent,
    getRepoConfigText,
    canRead,
    installationIdFor,
  };
}
