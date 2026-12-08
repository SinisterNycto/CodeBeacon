"use client";

import { useState } from "react";
import Insights from "@/components/Insights";
import PageHeading from "@/components/PageHeading";
import RepoList from "@/components/RepoList";
import SeverityChart from "@/components/SeverityChart";
import StatsRow from "@/components/StatsRow";
import { useApi } from "@/lib/useApi";
import type { Repo, Stats } from "@/types";

export default function Dashboard() {
  const repos = useApi<Repo[]>("/api/repos");
  const stats = useApi<Stats>("/api/stats");
  const [refreshed, setRefreshed] = useState(0);

  const refresh = () => {
    repos.reload();
    stats.reload();
    setRefreshed((value) => value + 1);
  };

  return (
    <>
      <PageHeading title="Repositories" onRefresh={refresh}>
        Repositories you can read on GitHub that CodeBeacon has received pull requests from.
      </PageHeading>

      {repos.loading && <p className="text-[16px] text-[var(--muted)]">Loading repositories.</p>}
      {repos.failed && <p className="panel p-6 text-[16px]">Repositories did not load. Refresh the page.</p>}
      {repos.data && <RepoList repos={repos.data} />}

      {stats.data && stats.data.totalReviews > 0 && (
        <>
          <StatsRow stats={stats.data} />
          <section className="panel p-5">
            <h2 className="text-[20px] font-medium">Findings by severity</h2>
            <SeverityChart stats={stats.data} />
          </section>
        </>
      )}

      <Insights key={refreshed} />
    </>
  );
}
