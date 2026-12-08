import type { Run } from "../types";

export function formatRate(rate: number | null): string {
  return rate === null ? "no signal yet" : `${Math.round(rate * 100)}%`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "unknown";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const SKIPPED: Record<string, string> = {
  daily_limit: "daily limit reached",
  pr_closed: "pull request closed",
  draft: "draft",
  superseded: "newer commit pushed",
  no_reviewable_files: "no files to review",
};

/** A pull request with no run was reviewed before runs were recorded. */
export function runLabel(run: Pick<Run, "status" | "reason"> | null): string {
  if (!run || run.status === "done") return "Reviewed";
  if (run.status === "queued") return run.reason === "retrying" ? "Waiting to retry" : "Queued";
  if (run.status === "running") return "Reviewing";
  if (run.status === "failed") return "Failed";
  const why = run.reason ? SKIPPED[run.reason] : undefined;
  return why ? `Skipped: ${why}` : "Skipped";
}
