"use client";

import { useParams } from "next/navigation";
import { format } from "date-fns";
import DiffView, { Finding } from "@/components/DiffView";
import PageHeading from "@/components/PageHeading";
import { formatCost, formatDuration } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import type { Review, ReviewDiff } from "@/types";

export default function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const review = useApi<Review>(`/api/reviews/${encodeURIComponent(id)}`);

  if (review.loading) return <p className="text-[16px] text-[var(--muted)]">Loading the review.</p>;
  if (!review.data) {
    return (
      <PageHeading title={review.status === 404 ? "Review not found" : "The review did not load"} back={{ href: "/dashboard", label: "repositories" }}>
        {review.status === 404 ? "It does not exist, or GitHub says you cannot read its repository." : "Refresh the page."}
      </PageHeading>
    );
  }
  return <ReviewBody review={review.data} />;
}

function ReviewBody({ review }: { review: Review }) {
  const diff = useApi<ReviewDiff>(`/api/reviews/${encodeURIComponent(review.id)}/diff`);
  const short = (sha: string | null) => sha?.slice(0, 7) ?? "";

  return (
    <>
      <PageHeading
        title={`#${review.prNumber} ${review.prTitle}`}
        back={{ href: `/dashboard/repo?name=${encodeURIComponent(review.repoName)}`, label: review.repoName }}
      >
        <p>
          {review.prAuthor} · {format(new Date(review.createdAt), "d MMM yyyy, HH:mm")}
          {review.commitSha && ` · commit ${short(review.commitSha)}`}
          {review.baseSha && `, changes since ${short(review.baseSha)}`}
        </p>
        <a
          className="link inline-flex min-h-[44px] items-center underline underline-offset-4"
          href={`https://github.com/${review.repoName}/pull/${review.prNumber}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open the pull request
        </a>
      </PageHeading>

      <section className="panel p-5">
        <h2 className="text-[20px] font-medium">Summary</h2>
        <p className="mt-2 max-w-[70ch] whitespace-pre-wrap break-words text-[16px] leading-[1.6]">
          {review.summary || "No summary was saved."}
        </p>
        <Usage usage={review.usage} />
      </section>

      <section className="grid gap-4">
        <h2 className="text-[24px] font-medium">Findings · {review.issues.length}</h2>
        {review.issues.length === 0 && <p className="text-[16px]">No new findings in this review.</p>}
        {diff.loading && review.issues.length > 0 && <p className="text-[16px] text-[var(--muted)]">Fetching the diff from GitHub.</p>}
        {!diff.loading && !diff.data?.available && (
          <>
            <p className="text-[16px] text-[var(--muted)]">
              GitHub can no longer show the reviewed diff (for example after a force-push). The findings are listed without it.
            </p>
            {review.issues.map((issue) => (
              <article key={issue.id} className="panel overflow-hidden">
                <h3 className="break-words px-4 py-3 font-mono text-[14px]">{issue.file}</h3>
                <Finding issue={issue} showLine />
              </article>
            ))}
          </>
        )}
        {diff.data?.available && diff.data.files.map((file) => (
          <DiffView
            key={file.filename}
            filename={file.filename}
            patch={file.patch}
            issues={review.issues.filter((issue) => issue.file === file.filename)}
          />
        ))}
      </section>
    </>
  );
}

function Usage({ usage }: { usage: Review["usage"] }) {
  if (!usage) return null;
  const facts = [
    { label: "Model", value: usage.models.join(", ") },
    { label: "Tokens in / out", value: `${usage.inputTokens.toLocaleString("en-US")} / ${usage.outputTokens.toLocaleString("en-US")}` },
    { label: "Run time", value: formatDuration(usage.runMs) },
    { label: "Cost at list price", value: formatCost(usage.costUsd) },
  ];
  return (
    <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-[var(--line)] pt-4 md:grid-cols-4">
      {facts.map((fact) => (
        <div key={fact.label} className="min-w-0">
          <dt className="text-[14px] text-[var(--muted)]">{fact.label}</dt>
          <dd className="mt-1 break-words font-mono text-[14px]">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}
