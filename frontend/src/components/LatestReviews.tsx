import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import SeverityBadges from "@/components/SeverityBadges";
import type { Review } from "@/types";

export default function LatestReviews({ reviews }: { reviews: Review[] }) {
  if (reviews.length === 0) {
    return (
      <p className="panel p-5 text-[16px] leading-[1.5]">
        No reviews yet. Open a pull request in a repository where CodeBeacon is installed.
      </p>
    );
  }

  return (
    <ul className="panel divide-y divide-[var(--line)] overflow-hidden">
      {reviews.map((review) => (
        <li key={review.id}>
          <Link href={`/dashboard/review/${review.id}`} className="row-link block px-5 py-4">
            <p className="break-words text-[16px]">
              {review.prTitle} <span className="font-mono text-[14px] text-[var(--muted)]">#{review.prNumber}</span>
            </p>
            <p className="mt-1 break-words text-[14px] text-[var(--muted)]">
              {review.repoName} · {formatDistanceToNow(new Date(review.createdAt), { addSuffix: true })}
              {review.commitSha && ` · commit ${review.commitSha.slice(0, 7)}`}
            </p>
            <div className="mt-2">
              <SeverityBadges issues={review.issues} />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
