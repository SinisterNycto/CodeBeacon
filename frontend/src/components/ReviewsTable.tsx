import { Review } from "@/types";
import { formatDistanceToNow } from "date-fns";

export default function ReviewsTable({
  reviews,
  onSelectReview,
  empty,
}: {
  reviews: Review[];
  onSelectReview: (r: Review) => void;
  empty: string;
}) {
  return (
    <div className="overflow-x-auto rounded-[8px] bg-[var(--surface)]">
      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-[var(--line)] text-[14px] text-[var(--muted)]">
            <th className="px-5 py-3 font-medium">Pull request</th>
            <th className="px-5 py-3 font-medium">Repository</th>
            <th className="px-5 py-3 font-medium">Author</th>
            <th className="px-5 py-3 font-medium">Verdict</th>
            <th className="px-5 py-3 font-medium">Findings</th>
            <th className="px-5 py-3 font-medium">Reviewed</th>
          </tr>
        </thead>
        <tbody>
          {reviews.map((review) => (
            <tr
              key={review.id}
              onClick={() => onSelectReview(review)}
              className="cursor-pointer border-b border-[var(--line)] last:border-0 hover:bg-[var(--bg)]"
            >
              <td className="max-w-[280px] truncate px-5 py-4 font-medium">
                #{review.prNumber} {review.prTitle}
              </td>
              <td className="px-5 py-4 text-[var(--muted)]">{review.repoName}</td>
              <td className="px-5 py-4 text-[var(--muted)]">{review.prAuthor}</td>
              <td className="px-5 py-4">{verdictLabel(review.verdict)}</td>
              <td className="px-5 py-4 font-mono">{review.issueCount}</td>
              <td className="whitespace-nowrap px-5 py-4 text-[var(--muted)]">
                {formatDistanceToNow(new Date(review.createdAt), { addSuffix: true })}
              </td>
            </tr>
          ))}
          {reviews.length === 0 && (
            <tr>
              <td colSpan={6} className="px-5 py-10 text-[var(--muted)]">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function verdictLabel(verdict: string) {
  if (verdict === "APPROVE") return "Approved";
  if (verdict === "REQUEST_CHANGES") return "Changes requested";
  if (verdict === "COMMENT") return "Comment";
  return verdict;
}
