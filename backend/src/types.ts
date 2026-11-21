import type { Issue, Review, User } from '@prisma/client';
import type { Config } from './config.js';

export type { Config };
export type { Issue, Review, User };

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
  countReviewsSince(installationId: number, since: Date): Promise<number>;
  findReview(input: { repoName: string; prNumber: number; commitSha: string }): Promise<Review | null>;
  createReview(data: NewReview): Promise<ReviewWithIssues>;
  alertRecipients(githubId: number): Promise<string[]>;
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
  patch?: string;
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

export interface Reviewer {
  reviewPRDiff(diffText: string): Promise<ReviewResult>;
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
