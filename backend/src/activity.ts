import type { Review, ReviewRun, RunStatus, RunTrigger } from '@prisma/client';

export type ActivityRun = Pick<ReviewRun,
  'repoName' | 'prNumber' | 'prTitle' | 'prAuthor' | 'status' | 'error' | 'trigger' | 'commitSha' | 'queuedAt' | 'finishedAt'>;

export type ActivityReview = Pick<Review, 'id' | 'repoName' | 'prNumber' | 'prTitle' | 'prAuthor' | 'issueCount' | 'createdAt'>;

const SKIP_REASONS = ['daily_limit', 'pr_closed', 'draft', 'superseded', 'no_reviewable_files'] as const;

export type RunReason = (typeof SKIP_REASONS)[number] | 'retrying' | 'error';

export interface PullSummary {
  prNumber: number;
  title: string;
  author: string;
  reviews: number;
  findings: number;
  latestReviewId: string | null;
  run: {
    status: RunStatus;
    reason: RunReason | null;
    trigger: RunTrigger;
    commitSha: string;
    queuedAt: Date;
    finishedAt: Date | null;
  } | null;
}

export interface RepoSummary {
  repoName: string;
  pullRequests: number;
  reviews: number;
  lastActivityAt: Date | null;
}

/**
 * Why a run is where it is, from a fixed list. The stored error text can hold
 * internal details and public repositories are visible to anyone signed in, so
 * it never leaves the server.
 */
export function runReason(status: RunStatus, error: string | null): RunReason | null {
  if (!error) return null;
  if (status === 'queued') return 'retrying';
  if (status === 'skipped') return SKIP_REASONS.find((reason) => reason === error) ?? 'error';
  return status === 'failed' ? 'error' : null;
}

const runActivity = (run: ActivityRun) => run.finishedAt ?? run.queuedAt;

/** One row per pull request of one repository, most recently active first. */
export function summarizePulls(runs: ActivityRun[], reviews: ActivityReview[], limit = 50): PullSummary[] {
  const pulls = new Map<number, PullSummary & { lastAt: number; titledAt: number }>();
  const pullFor = (prNumber: number) => {
    let pull = pulls.get(prNumber);
    if (!pull) {
      pull = { prNumber, title: '', author: '', reviews: 0, findings: 0, latestReviewId: null, run: null, lastAt: 0, titledAt: -1 };
      pulls.set(prNumber, pull);
    }
    return pull;
  };
  const seen = (pull: ReturnType<typeof pullFor>, item: { prTitle: string; prAuthor: string }, titledAt: Date, activeAt: Date) => {
    if (titledAt.getTime() >= pull.titledAt) {
      Object.assign(pull, { title: item.prTitle, author: item.prAuthor, titledAt: titledAt.getTime() });
    }
    pull.lastAt = Math.max(pull.lastAt, activeAt.getTime());
  };

  const newestReview = new Map<number, number>();
  for (const review of reviews) {
    const pull = pullFor(review.prNumber);
    pull.reviews += 1;
    pull.findings += review.issueCount;
    if (review.createdAt.getTime() >= (newestReview.get(review.prNumber) ?? 0)) {
      newestReview.set(review.prNumber, review.createdAt.getTime());
      pull.latestReviewId = review.id;
    }
    seen(pull, review, review.createdAt, review.createdAt);
  }
  for (const run of runs) {
    const pull = pullFor(run.prNumber);
    if (!pull.run || run.queuedAt >= pull.run.queuedAt) {
      const { status, error, trigger, commitSha, queuedAt, finishedAt } = run;
      pull.run = { status, reason: runReason(status, error), trigger, commitSha, queuedAt, finishedAt };
    }
    seen(pull, run, run.queuedAt, runActivity(run));
  }

  return [...pulls.values()]
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, limit)
    .map(({ lastAt: _lastAt, titledAt: _titledAt, ...pull }) => pull);
}

export function summarizeRepos(runs: ActivityRun[], reviews: ActivityReview[]): RepoSummary[] {
  const repos = new Map<string, { pulls: Set<number>; reviews: number; lastAt: number }>();
  const touch = (repoName: string, prNumber: number, at: Date) => {
    const repo = repos.get(repoName) ?? { pulls: new Set<number>(), reviews: 0, lastAt: 0 };
    repo.pulls.add(prNumber);
    repo.lastAt = Math.max(repo.lastAt, at.getTime());
    repos.set(repoName, repo);
    return repo;
  };
  for (const run of runs) touch(run.repoName, run.prNumber, runActivity(run));
  for (const review of reviews) touch(review.repoName, review.prNumber, review.createdAt).reviews += 1;
  return [...repos]
    .sort(([, a], [, b]) => b.lastAt - a.lastAt)
    .map(([repoName, repo]) => ({
      repoName, pullRequests: repo.pulls.size, reviews: repo.reviews, lastActivityAt: repo.lastAt ? new Date(repo.lastAt) : null,
    }));
}
