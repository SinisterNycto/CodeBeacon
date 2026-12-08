export type Severity = 'critical' | 'warning' | 'suggestion';

export type Issue = {
  id: string;
  reviewId: string;
  file: string;
  line: number;
  severity: Severity;
  message: string;
};

export type ReviewUsage = {
  models: string[];
  runMs: number | null;
};

export type Review = {
  id: string;
  repoName: string;
  prNumber: number;
  prTitle: string;
  prAuthor: string;
  summary: string;
  issueCount: number;
  commitSha: string | null;
  baseSha: string | null;
  createdAt: string;
  issues: Issue[];
  usage: ReviewUsage | null;
};

export type ReviewDiff = {
  available: boolean;
  files: Array<{ filename: string; patch: string | null }>;
};

export type Run = {
  status: 'queued' | 'running' | 'done' | 'failed' | 'skipped';
  reason: string | null;
  trigger: 'push' | 'comment';
  commitSha: string;
  queuedAt: string;
  finishedAt: string | null;
};

export type Pull = {
  prNumber: number;
  title: string;
  author: string;
  reviews: number;
  findings: number;
  latestReviewId: string | null;
  run: Run | null;
};

export type Repo = {
  repoName: string;
  pullRequests: number;
  reviews: number;
  lastActivityAt: string | null;
};

export type Stats = {
  totalReviews: number;
  totalIssues: number;
  critical: number;
  warning: number;
  suggestion: number;
};

export type Insights = {
  feedback: {
    comments: number;
    accepted: number;
    rejected: number;
    noSignal: number;
    acceptanceRate: number | null;
    thumbsUp: number;
    thumbsDown: number;
    resolved: number;
  };
};

export type RepoConfig = {
  found: boolean;
  path: string;
  config: {
    ignore: string[];
    rules: string[];
    severityThreshold: Severity;
    inlineComments: boolean;
  };
  warnings: string[];
};
