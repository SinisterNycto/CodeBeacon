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
          <li key={pull.prNumber} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4">
            <div className="min-w-0 flex-1 basis-[260px]">
              <p className="break-words text-[16px]">
                <span className="font-mono text-[14px] text-[var(--muted)]">#{pull.prNumber}</span> {pull.title}
              </p>
              <p className="mt-1 text-[14px] text-[var(--muted)]">
                {pull.author}
                {at && ` · ${formatDistanceToNow(new Date(at), { addSuffix: true })}`}
              </p>
            </div>
            <p className="flex items-center gap-2 text-[14px]">
              <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: DOT[pull.run?.status ?? "done"] }} />
              {runLabel(pull.run)}
            </p>
            <p className="text-[14px] text-[var(--muted)]">
              {pull.findings} {pull.findings === 1 ? "finding" : "findings"}
            </p>
            <div className="flex gap-4 text-[14px]">
              {pull.latestReviewId && (
                <Link className="link inline-flex min-h-[44px] items-center underline underline-offset-4" href={`/dashboard/review/${pull.latestReviewId}`}>
                  Open review
                </Link>
              )}
              <a
                className="link inline-flex min-h-[44px] items-center"
                href={`https://github.com/${repoName}/pull/${pull.prNumber}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub
              </a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
