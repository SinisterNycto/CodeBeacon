import type { WorkerGithub } from '../queue/worker.js';
import type { CheckRunResult, FindingComment, InlineComment, InlineOutcome, PullRequestFile, PullRequestInfo } from '../types.js';

export interface FakeGithubOptions {
  pr?: Partial<PullRequestInfo>;
  files?: PullRequestFile[];
  /** compareCommits answer; null means GitHub answered 404 (e.g. the base was force-pushed away). */
  compare?: { status: string; files: PullRequestFile[]; truncated?: boolean } | null;
  /** path -> head content */
  contents?: Record<string, string>;
  /** ref -> .codebeacon.yml text */
  configs?: Record<string, string>;
  /** What startCheckRun returns; null = no checks permission. */
  checkRunId?: bigint | null;
  inline?: InlineOutcome;
  /** Our inline comments as listFindingComments reports them. */
  findingComments?: FindingComment[];
  /** Throw from these methods. */
  fail?: Partial<Record<keyof WorkerGithub, Error>>;
}

export const patchFor = (lines: string[]) => `@@ -1,${lines.length} +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;

export const prFile = (filename: string, lines = ['const x = 1;'], extra: Partial<PullRequestFile> = {}): PullRequestFile => ({
  filename, status: 'modified', patch: patchFor(lines), additions: lines.length, deletions: 0, ...extra,
});

export const findingComment = (over: Partial<FindingComment> = {}): FindingComment => ({
  id: 1n, path: 'src/a.ts', line: 1, severity: 'warning', thumbsUp: 0, thumbsDown: 0, resolved: false,
  createdAt: new Date('2026-12-01T00:00:00Z'), ...over,
});

/** A GitHub that answers the worker's questions from fixed data and records what was published. */
export function createFakeGithub(options: FakeGithubOptions = {}) {
  const calls = {
    prs: 0,
    compares: [] as Array<[string, string]>,
    contentRefs: [] as Array<[string, string]>,
    configRefs: [] as string[],
    startedChecks: 0,
    finished: [] as Array<{ id: bigint } & CheckRunResult>,
    inline: [] as Array<{ runId: string; commitId: string; comments: InlineComment[] }>,
    summaries: [] as Array<{ body: string; knownId: bigint | null }>,
    feedbackReads: [] as Array<[string, number]>,
  };
  const pr: PullRequestInfo = {
    number: 7, title: 'Add thing', state: 'open', draft: false, headSha: 'head1', baseSha: 'base1', author: 'octocat', authorId: 1,
    ...options.pr,
  };
  const failIf = (name: keyof WorkerGithub) => {
    const error = options.fail?.[name];
    if (error) throw error;
  };

  const github: WorkerGithub = {
    async getOctokit() { failIf('getOctokit'); return { request: async () => ({ data: {} }) }; },
    async getPullRequest() { failIf('getPullRequest'); calls.prs += 1; return { ...pr }; },
    async listPullRequestFiles() { failIf('listPullRequestFiles'); return options.files ?? [prFile('src/a.ts')]; },
    async listFindingComments(octokit, owner, repo, n) {
      failIf('listFindingComments');
      calls.feedbackReads.push([`${owner}/${repo}`, n]);
      return options.findingComments ?? [];
    },
    async compareCommits(octokit, owner, repo, base, head) {
      failIf('compareCommits');
      calls.compares.push([base, head]);
      return options.compare === undefined ? { status: 'ahead', files: [], truncated: false } : options.compare && { truncated: false, ...options.compare };
    },
    async getFileContent(octokit, owner, repo, path, ref) {
      failIf('getFileContent');
      calls.contentRefs.push([path, ref]);
      return options.contents?.[path] ?? null;
    },
    async getRepoConfigText(octokit, owner, repo, ref) {
      failIf('getRepoConfigText');
      calls.configRefs.push(ref);
      return options.configs?.[ref] ?? null;
    },
    async startCheckRun() {
      failIf('startCheckRun');
      calls.startedChecks += 1;
      return options.checkRunId === undefined ? 900n : options.checkRunId;
    },
    async finishCheckRun(octokit, owner, repo, id, result) {
      failIf('finishCheckRun');
      calls.finished.push({ id, ...result });
      return 'finished';
    },
    async postInlineReview(octokit, owner, repo, n, { runId, commitId, comments }) {
      failIf('postInlineReview');
      calls.inline.push({ runId, commitId, comments });
      return comments.length ? options.inline ?? 'posted' : 'none';
    },
    async upsertSummaryComment(octokit, owner, repo, n, body, knownId) {
      failIf('upsertSummaryComment');
      calls.summaries.push({ body, knownId });
      return knownId ?? 500n;
    },
  };
  return { github, calls, pr };
}
