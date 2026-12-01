import { Issue, Review } from "@/types";
import { X } from "lucide-react";

export default function ReviewDetail({
  review,
  onClose,
}: {
  review: Review;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-2xl flex-col overflow-y-auto bg-[var(--bg)]"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-labelledby="review-title"
      >
        <div className="sticky top-0 flex items-start justify-between gap-4 border-b border-[var(--line)] bg-[var(--bg)] px-6 py-5">
          <div>
            <h2 id="review-title" className="text-[24px] font-medium tracking-[-0.03em]">
              #{review.prNumber} {review.prTitle}
            </h2>
            <p className="mt-2 text-[14px] text-[var(--muted)]">
              {review.repoName} · {review.prAuthor} ·{" "}
              <a
                className="link"
                href={`https://github.com/${review.repoName}/pull/${review.prNumber}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open the pull request
              </a>
            </p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn" aria-label="Close review">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-6 py-6">
          <h3 className="text-[14px] text-[var(--muted)]">Summary</h3>
          <p className="mt-2 max-w-[62ch] text-[16px] leading-[1.6]">{review.summary || "No summary was saved."}</p>

          <h3 className="mt-10 text-[14px] text-[var(--muted)]">Findings · {review.issues.length}</h3>
          {review.issues.length === 0 ? (
            <p className="mt-3 text-[16px]">No findings on this pull request.</p>
          ) : (
            <ul className="mt-4 grid gap-3">
              {review.issues.map((issue) => (
                <IssueCard key={issue.id} issue={issue} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function IssueCard({ issue }: { issue: Issue }) {
  return (
    <li className="rounded-[8px] bg-[var(--surface)] p-4">
      <p className="font-mono text-[13px]">
        {issue.file}:{issue.line}
        <span className="ml-3 font-sans text-[var(--muted)]">{issue.severity}</span>
      </p>
      <p className="mt-2 text-[16px] leading-[1.5]">{issue.message}</p>
    </li>
  );
}
