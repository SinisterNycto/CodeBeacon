import type { Issue, Review, ReviewRun, RunStatus, User } from '@prisma/client';
import type { Config } from './config.js';

export type { Config };
export type { Issue, Review, ReviewRun, RunStatus, User };

export type Verdict = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export type Severity = 'critical' | 'warning' | 'suggestion';

export interface ReviewIssue {
  file: string;
  line: number;
  severity: Severity;
  message: string;
}

/** What the model returns once normalised. */
export interface ReviewResult {
  summary: string;
  verdict: Verdict;
  issues: ReviewIssue[];
}

export type ReviewWithIssues = Review & { issues: Issue[] };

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
  issues: NewIssue[];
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
  listReviews(input: { repoNames: string[]; repo?: string; limit?: number }): Promise<ReviewWithIssues[]>;
  reviewStats(repoNames: string[]): Promise<ReviewStats>;
  createReview(data: NewReview): Promise<ReviewWithIssues>;
  alertRecipients(githubId: number): Promise<string[]>;

  /**
   * Decide whether a delivery becomes a queued run, atomically per
   * installation: duplicate delivery or already handled commit -> duplicate;
   * daily limit reached -> skipped; otherwise the run is queued and
   * `enqueue` runs inside the same transaction (if it throws, nothing is kept).
   */
  admitRun(input: RunInput, limit: { dailyLimit: number; since: Date }, enqueue: Enqueue): Promise<{ outcome: AdmitOutcome; run: ReviewRun }>;
  getRun(id: string): Promise<ReviewRun | null>;
  /** queued or running -> running, attempts + 1. Null if the run is finished. */
  startRun(id: string): Promise<ReviewRun | null>;
  requeueRun(id: string, error: string): Promise<void>;
  failRun(id: string, error: string): Promise<void>;
  skipRun(id: string, reason: string): Promise<void>;
  /** Save the review and mark the run done, in one transaction. */
  completeRun(id: string, result: RunResult): Promise<ReviewWithIssues>;
}

/** Line numbers GitHub accepts for review comments, per file. */
export type LineMap = Map<string, Set<number>>;

/**
 * The subset of an Octokit instance we use. Kept structural so tests can pass
 * small fakes.
 */
export interface OctokitLike {
  request(route: string, params?: Record<string, unknown>): Promise<{ data: any }>; // any: GitHub response shapes vary by route
  paginate?(route: string, params?: Record<string, unknown>): Promise<any[]>; // any: as above
}

export interface PullRequestFile {
  filename: string;
  status?: string;
  /** Missing for binary files and for diffs GitHub considers too large. */
  patch?: string;
  additions?: number;
  deletions?: number;
}

export interface Github {
  getOctokit(installationId: number): Promise<OctokitLike>;
  getPRFiles(octokit: OctokitLike, owner: string, repo: string, pullNumber: number): Promise<{ text: string; lineMap: LineMap }>;
  postReviewComments(
    octokit: OctokitLike,
    owner: string,
    repo: string,
    pullNumber: number,
    commitId: string,
    review: ReviewResult,
    lineMap: LineMap,
  ): Promise<void>;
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
  reviewPRDiff(diffText: string): Promise<ReviewResult>;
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
