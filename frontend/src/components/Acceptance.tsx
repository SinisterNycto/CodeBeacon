import Breakdown from "@/components/Breakdown";
import { formatRate } from "@/lib/format";
import type { Insights } from "@/types";

export default function Acceptance({ feedback }: { feedback: Insights["feedback"] }) {
  return (
    <section className="panel p-5">
      <h2 className="text-[16px] font-medium">Were the comments useful?</h2>
      {feedback.comments === 0 ? (
        <p className="mt-2 text-[14px] leading-[1.5] text-[var(--muted)]">
          No reactions yet. React with 👍 or 👎 on a comment on GitHub, or resolve its thread.
        </p>
      ) : (
        <>
          <p className="mt-3 font-mono text-[32px] leading-none">{formatRate(feedback.acceptanceRate)}</p>
          <p className="mb-4 mt-2 text-[14px] text-[var(--muted)]">
            accepted, from {feedback.comments} inline {feedback.comments === 1 ? "comment" : "comments"}
          </p>
          <Breakdown
            parts={[
              { label: "Accepted", count: feedback.accepted, color: "var(--good)" },
              { label: "Rejected", count: feedback.rejected, color: "var(--critical)" },
              { label: "No reaction", count: feedback.noSignal, color: "var(--muted)" },
            ]}
          />
          {feedback.resolved > 0 && (
            <p className="mt-3 text-[13px] leading-[1.5] text-[var(--muted)]">
              A resolved thread with no reaction counts as accepted.
            </p>
          )}
        </>
      )}
    </section>
  );
}
