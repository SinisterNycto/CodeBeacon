"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Acceptance from "@/components/Acceptance";
import PageHeading from "@/components/PageHeading";
import PullsTable from "@/components/PullsTable";
import RepoConfig from "@/components/RepoConfig";
import { useApi } from "@/lib/useApi";
import type { Insights, Pull } from "@/types";

const BACK = { href: "/dashboard", label: "overview" };

const inProgress = (pulls: Pull[]) => pulls.some((pull) => pull.run?.status === "queued" || pull.run?.status === "running");

function Repository() {
  const name = useSearchParams().get("name") ?? "";
  const query = `repo=${encodeURIComponent(name)}`;
  const pulls = useApi<Pull[]>(`/api/pulls?${query}`, inProgress);
  const insights = useApi<Insights>(`/api/insights?${query}`);

  if (pulls.status === 404) {
    return (
      <PageHeading title="Repository not found" back={BACK}>
        CodeBeacon has no pull requests for it, or GitHub says you cannot read it.
      </PageHeading>
    );
  }

  const refresh = () => {
    pulls.reload();
    insights.reload();
  };

  return (
    <>
      <PageHeading title={name} back={BACK} onRefresh={refresh} refreshing={pulls.refreshing || insights.refreshing} />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <h2 className="mb-3 text-[20px] font-medium">Pull requests</h2>
          {pulls.loading && <p className="text-[16px] text-[var(--muted)]">Loading pull requests.</p>}
          {pulls.failed && <p className="panel p-5 text-[16px]">Pull requests did not load. Press Refresh.</p>}
          {pulls.data && <PullsTable repoName={name} pulls={pulls.data} />}
        </section>
        {pulls.data && (
          <aside className="grid min-w-0 gap-4 lg:mt-10">
            {insights.data && <Acceptance feedback={insights.data.feedback} />}
            <RepoConfig repo={name} />
          </aside>
        )}
      </div>
    </>
  );
}

export default function RepositoryPage() {
  return (
    <Suspense>
      <Repository />
    </Suspense>
  );
}
