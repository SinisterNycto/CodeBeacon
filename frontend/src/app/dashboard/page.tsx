"use client";

import Acceptance from "@/components/Acceptance";
import Breakdown from "@/components/Breakdown";
import LatestReviews from "@/components/LatestReviews";
import PageHeading from "@/components/PageHeading";
import RepoList from "@/components/RepoList";
import StatsRow from "@/components/StatsRow";
import { formatRate } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import type { Insights, Repo, Review, Stats } from "@/types";

const SHOWN = 10;

export default function Dashboard() {
  const reviews = useApi<Review[]>("/api/reviews");
  const repos = useApi<Repo[]>("/api/repos");
  const stats = useApi<Stats>("/api/stats");
  const insights = useApi<Insights>("/api/insights");
  const all = [reviews, repos, stats, insights];

  return (
    <>
      <PageHeading title="Overview" onRefresh={() => all.forEach((request) => request.reload())} refreshing={all.some((request) => request.refreshing)}>
        Reviews of repositories you can read on GitHub.
      </PageHeading>

      {all.some((request) => request.failed) && (
        <p className="panel p-5 text-[16px]">Some of this page did not load. Press Refresh.</p>
      )}

      {stats.data && (
        <StatsRow
          items={[
            { label: "Reviews", value: stats.data.totalReviews },
            { label: "Findings", value: stats.data.totalIssues },
            { label: "Critical", value: stats.data.critical },
            {
              label: "Accepted",
              value: insights.data?.feedback.acceptanceRate == null ? "none yet" : formatRate(insights.data.feedback.acceptanceRate),
            },
          ]}
        />
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <h2 className="mb-3 text-[20px] font-medium">Latest reviews</h2>
          {reviews.loading && <p className="text-[16px] text-[var(--muted)]">Loading reviews.</p>}
          {reviews.data && <LatestReviews reviews={reviews.data.slice(0, SHOWN)} />}
        </section>

        <aside className="grid min-w-0 gap-4 lg:mt-10">
          {repos.data && <RepoList repos={repos.data} />}
          {stats.data && stats.data.totalIssues > 0 && (
            <section className="panel p-5">
              <h2 className="mb-4 text-[16px] font-medium">Findings by severity</h2>
              <Breakdown
                parts={[
                  { label: "Critical", count: stats.data.critical, color: "var(--critical)" },
                  { label: "Warning", count: stats.data.warning, color: "var(--warning)" },
                  { label: "Suggestion", count: stats.data.suggestion, color: "var(--suggestion)" },
                ]}
              />
            </section>
          )}
          {insights.data && <Acceptance feedback={insights.data.feedback} />}
        </aside>
      </div>
    </>
  );
}
