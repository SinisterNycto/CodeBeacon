"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Insights from "@/components/Insights";
import PageHeading from "@/components/PageHeading";
import PullsTable from "@/components/PullsTable";
import RepoConfig from "@/components/RepoConfig";
import { useApi } from "@/lib/useApi";
import type { Pull } from "@/types";

const BACK = { href: "/dashboard", label: "repositories" };

const inProgress = (pulls: Pull[]) => pulls.some((pull) => pull.run?.status === "queued" || pull.run?.status === "running");

function Repository() {
  const name = useSearchParams().get("name") ?? "";
  const pulls = useApi<Pull[]>(`/api/pulls?repo=${encodeURIComponent(name)}`, inProgress);
  const [refreshed, setRefreshed] = useState(0);

  if (pulls.status === 404) {
    return (
      <PageHeading title="Repository not found" back={BACK}>
        CodeBeacon has no pull requests for it, or GitHub says you cannot read it.
      </PageHeading>
    );
  }

  const refresh = () => {
    pulls.reload();
    setRefreshed((value) => value + 1);
  };

  return (
    <>
      <PageHeading title={name} back={BACK} onRefresh={refresh} />
      <section>
        <h2 className="mb-4 text-[24px] font-medium">Pull requests</h2>
        {pulls.loading && <p className="text-[16px] text-[var(--muted)]">Loading pull requests.</p>}
        {pulls.failed && <p className="panel p-6 text-[16px]">Pull requests did not load. Refresh the page.</p>}
        {pulls.data && <PullsTable repoName={name} pulls={pulls.data} />}
      </section>
      {pulls.data && (
        <>
          <Insights key={`insights-${refreshed}`} repo={name} />
          <RepoConfig key={`config-${refreshed}`} repo={name} />
        </>
      )}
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
