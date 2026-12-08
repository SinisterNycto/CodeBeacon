import type { Issue, Review, ReviewRun, RunStatus, RunTrigger, User } from '@prisma/client';
import type { Config } from './config.js';
import type { FeedbackStats } from './feedback/rate.js';
import type { CallRecord } from './model/meter.js';
import type { DailyUsage, ReviewUsage, UsageStats } from './model/usage.js';
import type { PullSummary, RepoSummary } from './activity.js';

export type { CallRecord, Config, DailyUsage, FeedbackStats, PullSummary, RepoSummary, ReviewUsage, UsageStats };
export type { Issue, Review, ReviewRun, RunStatus, RunTrigger, User };

export type Verdict = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export type Severity = 'critical' | 'warning' | 'suggestion';

export interface ReviewIssue {
  file: string;
  line: number;
  severity: Severity;
  message: string;
}

export type ReviewWithIssues = Review & { issues: Issue[] };

/** A review and what its model calls cost; null for reviews with none recorded. */
export type ReviewWithUsage = ReviewWithIssues & { usage: ReviewUsage | null };

export interface ReviewStats {
  totalReviews: number;
  totalIssues: number;
  critical: number;
  warning: number;
  suggestion: number;
}

export interface NewIssue {
  file: string;
  line: number;
  severity: string;
  message: string;
  fingerprint?: string | null;
}

export interface NewReview {
  repoName: string;
  prNumber: number;
  prTitle: string;
  prAuthor: string;
  prAuthorId?: number | null;
  installationId?: number | null;
  verdict: string;
  summary: string;
  commitSha?: string | null;
  baseSha?: string | null;
  createdAt?: Date;
  issues?: NewIssue[];
}

export interface RepoAccessRow {
  repoName: string;
  canRead: boolean;
  checkedAt: Date;
}

/** What a webhook delivery tells us about the commit to review. */
export interface RunInput {
  deliveryId: string;
  installationId: number;
  repoName: string;
  prNumber: number;
  prTitle: string;
  prAuthor: string;
  prAuthorId: number | null;
  commitSha: string;
  /** Defaults to push. */
  trigger?: RunTrigger;
}

export type AdmitOutcome = 'queued' | 'duplicate' | 'skipped';

/**
 * Runs SQL on the admission transaction. pg-boss accepts this shape as its
 * `db` option, so the job insert commits or rolls back with the run row.
 */
export interface QueueDb {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: any[] }>; // any: pg-boss reads its own result rows
}

export type Enqueue = (run: ReviewRun, db: QueueDb | null) => Promise<void>;

/** The model's answer, as saved once a run is done. */
export interface RunResult {
  verdict: string;
  summary: string;
  /** The commit an incremental review compared against; null or absent for a full review. */
  baseSha?: string | null;
  issues: NewIssue[];
}

/** A finding saved on an earlier review of the same PR. */
export interface EarlierFinding {
  file: string;
  line: number;
  message: string;
  fingerprint: string | null;
}

/**
 * Every database query the app makes. Routes and the webhook depend on this
 * interface, not on Prisma, so tests can swap in testing/fakeStore.ts.
 */
export interface Store {
  syncUser(input: { clerkId: string; githubId: number; githubLogin: string }): Promise<User>;
  updateAlertEmail(clerkId: string, alertEmail: string | null): Promise<User>;
  reviewedRepos(): Promise<Array<{ repoName: string; installationId: number | null }>>;
  setInstallationForRepo(repoName: string, installationId: number): Promise<void>;
  getRepoAccess(userId: string): Promise<RepoAccessRow[]>;
  saveRepoAccess(userId: string, repoName: string, canRead: boolean, checkedAt: Date): Promise<void>;
  listReviews(input: { repoNames: string[]; repo?: string; limit?: number }): Promise<ReviewWithUsage[]>;
  reviewStats(repoNames: string[]): Promise<ReviewStats>;
  createReview(data: NewReview): Promise<ReviewWithIssues>;
  alertRecipients(githubId: number): Promise<string[]>;

  /**
   * Decide whether a delivery becomes a queued run, atomically per
   * installation. Duplicate delivery -> duplicate. A push run for a commit
   * that is queued, running or done -> duplicate; a comment run while the PR
   * has a queued or running run -> duplicate. Daily limit reached -> skipped.
   * Otherwise the run is queued and `enqueue` runs inside the same
   * transaction (if it throws, nothing is kept).
   */
  admitRun(input: RunInput, limit: { dailyLimit: number; since: Date }, enqueue: Enqueue): Promise<{ outcome: AdmitOutcome; run: ReviewRun }>;
  getRun(id: string): Promise<ReviewRun | null>;
  /** queued or running -> running, attempts + 1. Null if the run is finished. */
  startRun(id: string): Promise<ReviewRun | null>;
  requeueRun(id: string, error: string): Promise<void>;
  failRun(id: string, error: string): Promise<void>;
  skipRun(id: string, reason: string): Promise<void>;
  /** Save the review and mark the run done, in one transaction. Throws unless the run is running. */
  completeRun(id: string, result: RunResult): Promise<ReviewWithIssues>;
  setCheckRunId(runId: string, checkRunId: bigint): Promise<void>;

  /** Head commit of the newest done run on the PR, other than `excludeRunId`. */
  lastReviewedSha(repoName: string, prNumber: number, excludeRunId: string): Promise<string | null>;
  /** Every finding saved on the PR so far. */
  earlierFindings(repoName: string, prNumber: number): Promise<EarlierFinding[]>;
  getSummaryCommentId(repoName: string, prNumber: number): Promise<bigint | null>;
  setSummaryCommentId(repoName: string, prNumber: number, commentId: bigint): Promise<void>;
  /** The model requests a run made, failed ones included; a retried run adds to them. */
  recordModelCalls(runId: string, calls: CallRecord[]): Promise<void>;
  /** The PR's stored comments become exactly this list: deleted ones stop counting. */
  saveBotComments(repoName: string, prNumber: number, comments: FindingComment[], syncedAt: Date): Promise<void>;
  feedbackStats(repoNames: string[]): Promise<FeedbackStats>;
  usageStats(repoNames: string[]): Promise<UsageStats>;
  /** Model calls per UTC day since `since`, oldest first. */
  dailyUsage(repoNames: string[], since: Date): Promise<DailyUsage[]>;
  repoActivity(repoNames: string[]): Promise<RepoSummary[]>;
  /** The repository's pull requests with their latest run, newest activity first. */
  listPulls(repoName: string, limit?: number): Promise<PullSummary[]>;
  getReview(id: string): Promise<ReviewWithUsage | null>;
}

/** Line numbers GitHub accepts for review comments, per file. */
export type LineMap = Map<string, Set<number>>;

/**
 * The subset of an Octokit instance we use. Kept structural so tests can pass
 * small fakes.
 */
export interface OctokitLike {
  request(route: string, params?: Record<string, unknown>): Promise<{ data: any }>; // any: GitHub response shapes vary by route
}

export interface PullRequestFile {
  filename: string;
  status?: string;
  /** Missing for binary files and for diffs GitHub considers too large. */
  patch?: string;
  additions?: number;
  deletions?: number;
}

export interface CompareResult {
  /** 'ahead' when base is an ancestor of head; 'diverged' after a force-push. */
  status: string;
  files: PullRequestFile[];
  /** GitHub lists at most 300 files in a comparison. */
  truncated: boolean;
}

export interface PullRequestInfo {
  number: number;
  title: string;
  state: 'open' | 'closed';
  draft: boolean;
  headSha: string;
  baseSha: string;
  author: string;
  authorId: number | null;
}

export type ReactionContent = 'eyes' | '+1' | 'rocket';

export interface InlineComment {
  path: string;
  line: number;
  body: string;
}

export type InlineOutcome = 'posted' | 'already_posted' | 'none' | 'rejected';

export interface CheckRunResult {
  conclusion: 'success' | 'neutral';
  output: {
    title: string;
    summary: string;
    annotations: Array<{
      path: string; start_line: number; end_line: number;
      annotation_level: 'notice' | 'warning' | 'failure'; title: string; message: string;
    }>;
  };
}

/** One of our inline comments, with what people did about it. */
export interface FindingComment {
  id: bigint;
  path: string;
  line: number | null;
  severity: Severity;
  thumbsUp: number;
  thumbsDown: number;
  resolved: boolean;
  createdAt: Date;
}

/** A pull request whose feedback should be read again. */
export interface FeedbackTarget {
  installationId: number;
  repoName: string;
  prNumber: number;
}

export interface Github {
  getOctokit(installationId: number): Promise<OctokitLike>;
  getPullRequest(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<PullRequestInfo>;
  addReaction(octokit: OctokitLike, owner: string, repo: string, commentId: number, content: ReactionContent): Promise<void>;
  /** Null when the app lacks the checks permission. */
  startCheckRun(octokit: OctokitLike, owner: string, repo: string, headSha: string): Promise<bigint | null>;
  finishCheckRun(octokit: OctokitLike, owner: string, repo: string, id: bigint, result: CheckRunResult): Promise<'finished' | 'already_finished'>;
  upsertSummaryComment(octokit: OctokitLike, owner: string, repo: string, pullNumber: number, body: string, knownId: bigint | null): Promise<bigint>;
  postInlineReview(
    octokit: OctokitLike, owner: string, repo: string, pullNumber: number,
    review: { commitId: string; runId: string; comments: InlineComment[] },
  ): Promise<InlineOutcome>;
  listPullRequestFiles(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<PullRequestFile[]>;
  /** Our inline comments on the PR. Throws on any GraphQL error, never a partial list. */
  listFindingComments(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<FindingComment[]>;
  /** Files changed between two commits; null when GitHub can't compare them (404). */
  compareCommits(octokit: OctokitLike, owner: string, repo: string, base: string, head: string): Promise<CompareResult | null>;
  /** A file's text at `ref`; null if it can't be read (missing, no permission, over 1 MB, binary). */
  getFileContent(octokit: OctokitLike, owner: string, repo: string, path: string, ref: string): Promise<string | null>;
  getRepoConfigText(octokit: OctokitLike, owner: string, repo: string, ref: string): Promise<string | null>;
  canRead(installationId: number, repoFullName: string, login: string): Promise<boolean>;
  installationIdFor(repoFullName: string): Promise<number | null>;
}

/** Everything the model sees about one changed file. */
export interface FileReviewInput {
  filename: string;
  status: string;
  /** The patch with new-file line numbers on the left (review/context.ts). */
  numberedPatch: string;
  /** Numbered head-version lines around the hunks, or null if the file couldn't be read. */
  context: string | null;
  prTitle: string;
  /** From the base branch's .codebeacon.yml. */
  rules: string[];
  /** Findings already reported on this file, so the model doesn't repeat them. */
  earlier: Array<{ line: number; message: string }>;
}

export interface FileReview {
  /** One sentence on what changed in the file. */
  summary: string;
  issues: ReviewIssue[];
}

export interface Reviewer {
  reviewFile(input: FileReviewInput): Promise<FileReview>;
}

export interface Mailer {
  sendAlertEmail(subject: string, text: string, html: string, to: string | null | undefined): Promise<void>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      clerkUserId?: string;
      user?: User;
    }
  }
}
