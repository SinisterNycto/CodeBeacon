import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { runLabel } from "@/lib/format";
import type { Pull } from "@/types";

const DOT: Record<string, string> = {
  queued: "var(--warning)",
  running: "var(--warning)",
  failed: "var(--critical)",
  skipped: "var(--muted)",
  done: "var(--good)",
};

export default function PullsTable({ repoName, pulls }: { repoName: string; pulls: Pull[] }) {
  if (pulls.length === 0) {
    return <p className="panel p-6 text-[16px]">No pull requests yet.</p>;
  }

  return (
    <ul className="panel divide-y divide-[var(--line)]">
      {pulls.map((pull) => {
        const at = pull.run?.finishedAt ?? pull.run?.queuedAt;
        return (
          <li key={pull.prNumber} className="px-5 py-4">
            <p className="break-words text-[16px]">
              {pull.title} <span className="font-mono text-[14px] text-[var(--muted)]">#{pull.prNumber}</span>
            </p>
            <p className="mt-1 text-[14px] text-[var(--muted)]">
              {pull.author}
              {at && ` · ${formatDistanceToNow(new Date(at), { addSuffix: true })}`}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-5 text-[14px]">
              <span className="flex items-center gap-2">
                <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: DOT[pull.run?.status ?? "done"] }} />
                {runLabel(pull.run)}
              </span>
              <span className="text-[var(--muted)]">
                {pull.findings} {pull.findings === 1 ? "finding" : "findings"}
              </span>
              <span className="flex flex-1 justify-end gap-5">
                {pull.latestReviewId && (
                  <Link className="link inline-flex min-h-[44px] items-center underline underline-offset-4" href={`/dashboard/review/${pull.latestReviewId}`}>
                    Open review
                  </Link>
                )}
                <a
                  className="link inline-flex min-h-[44px] items-center text-[var(--muted)]"
                  href={`https://github.com/${repoName}/pull/${pull.prNumber}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  GitHub
                </a>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
