"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { RefreshCw, Settings } from "lucide-react";
import { SignInButton, UserButton, useClerk, useUser } from "@clerk/nextjs";
import StatsRow from "@/components/StatsRow";
import ReviewsTable from "@/components/ReviewsTable";
import ReviewDetail from "@/components/ReviewDetail";
import SeverityChart from "@/components/SeverityChart";
import SettingsPanel from "@/components/SettingsPanel";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Review, Stats } from "@/types";

type Account =
  | { status: "loading" }
  | { status: "not_linked" }
  | { status: "linked"; githubLogin: string }
  | { status: "error" };

async function loadAccount(): Promise<Account> {
  try {
    const res = await fetch("/api/me", { cache: "no-store" });
    const body = await res.json().catch(() => null);
    if (res.status === 403 && body?.error === "github_not_linked") return { status: "not_linked" };
    if (res.ok && body?.githubLogin) return { status: "linked", githubLogin: body.githubLogin };
  } catch (error) {
    console.error("Failed to load account:", error);
  }
  return { status: "error" };
}

export default function Dashboard() {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [selectedReview, setSelectedReview] = useState<Review | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const { isSignedIn, user, isLoaded } = useUser();
  const { openUserProfile } = useClerk();
  const [account, setAccount] = useState<Account>({ status: "loading" });
  const [verdictFilter, setVerdictFilter] = useState("ALL");
  const [repoFilter, setRepoFilter] = useState("ALL");

  const linkedAccountCount = user?.externalAccounts?.length ?? 0;
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    loadAccount().then((next) => {
      if (!cancelled) setAccount(next);
    });
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, linkedAccountCount]);

  const isLinked = Boolean(isSignedIn) && account.status === "linked";

  const fetchData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [reviewsRes, statsRes] = await Promise.all([
        fetch("/api/reviews", { cache: "no-store" }),
        fetch("/api/stats", { cache: "no-store" }),
      ]);
      if (reviewsRes.ok) setReviews(await reviewsRes.json());
      if (statsRes.ok) setStats(await statsRes.json());
    } catch (error) {
      console.error("Failed to fetch dashboard data:", error);
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!isLinked) return;
    const initial = setTimeout(fetchData, 0);
    const interval = setInterval(fetchData, 30000);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [isLinked, fetchData]);

  const visibleReviews = useMemo(() => (isLinked ? reviews : []), [isLinked, reviews]);
  const uniqueRepos = useMemo(() => Array.from(new Set(visibleReviews.map((review) => review.repoName))), [visibleReviews]);

  const filteredReviews = useMemo(() => {
    return visibleReviews.filter((review) => {
      const matchVerdict = verdictFilter === "ALL" || review.verdict === verdictFilter;
      const matchRepo = repoFilter === "ALL" || review.repoName === repoFilter;
      return matchVerdict && matchRepo;
    });
  }, [visibleReviews, verdictFilter, repoFilter]);

  const filteredStats = useMemo(() => {
    return {
      totalReviews: filteredReviews.length,
      totalIssues: filteredReviews.reduce((acc, review) => acc + (review.issueCount || 0), 0),
      critical: filteredReviews.reduce((acc, review) => acc + (review.issues?.filter((issue) => issue.severity?.toLowerCase() === "critical").length || 0), 0),
      warning: filteredReviews.reduce((acc, review) => acc + (review.issues?.filter((issue) => issue.severity?.toLowerCase() === "warning").length || 0), 0),
      suggestion: filteredReviews.reduce((acc, review) => acc + (review.issues?.filter((issue) => issue.severity?.toLowerCase() === "suggestion").length || 0), 0),
    };
  }, [filteredReviews]);

  const noFilters = verdictFilter === "ALL" && repoFilter === "ALL";
  const shownStats = isLinked && noFilters && stats ? stats : filteredStats;
  const empty = noFilters
    ? "No reviews yet. They appear here after a pull request is reviewed."
    : "No reviews match this filter.";

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--ink)]">
      <header className="border-b border-[var(--line)]">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link href="/" className="text-[20px] font-medium tracking-[-0.03em]">
            CodeBeacon
          </Link>
          <div className="flex items-center gap-3">
            {!isSignedIn && (
              <SignInButton mode="modal">
                <button className="btn btn-primary" type="button">Sign in</button>
              </SignInButton>
            )}
            {isSignedIn && (
              <>
                <ThemeToggle />
                <button type="button" onClick={() => setShowSettings(true)} className="icon-btn" aria-label="Open alert settings">
                  <Settings className="h-4 w-4" />
                </button>
                <button type="button" onClick={fetchData} disabled={isRefreshing || !isLinked} className="btn btn-secondary disabled:opacity-50">
                  <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
                  Refresh
                </button>
                <UserButton />
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1200px] flex-col gap-8 px-6 py-10">
        <div>
          <h1 className="text-[40px] font-medium tracking-[-0.04em]">Reviews</h1>
          <p className="mt-2 max-w-[52ch] text-[16px] leading-[1.5] text-[var(--muted)]">
            {isLinked && account.status === "linked"
              ? `Pull requests reviewed for @${account.githubLogin}. Totals cover every saved review until you filter.`
              : "Totals, severity, and the latest reviews for repositories you can read."}
          </p>
        </div>

        {isLoaded && !isSignedIn && (
          <p className="text-[16px]">Sign in with GitHub to load reviews.</p>
        )}

        {isSignedIn && account.status === "loading" && <p className="text-[16px] text-[var(--muted)]">Loading your account.</p>}

        {isSignedIn && account.status === "not_linked" && (
          <section className="rounded-[8px] bg-[var(--surface)] p-6">
            <h2 className="text-[24px] font-medium">Connect GitHub</h2>
            <p className="mt-2 max-w-[48ch] text-[16px] leading-[1.5]">
              Connect the GitHub account on your sign-in to see reviews for repositories you can read.
            </p>
            <button type="button" onClick={() => openUserProfile()} className="btn btn-primary mt-5">
              Connect GitHub
            </button>
          </section>
        )}

        {isSignedIn && account.status === "error" && (
          <p className="text-[16px]">The account did not load. Refresh the page.</p>
        )}

        {isLinked && (
          <>
            <StatsRow stats={shownStats} />
            <section className="grid gap-6 lg:grid-cols-[280px_1fr]">
              <form className="rounded-[8px] bg-[var(--surface)] p-5">
                <h2 className="text-[20px] font-medium">Filters</h2>
                <label className="mt-4 block text-[14px] text-[var(--muted)]" htmlFor="verdict">
                  Verdict
                </label>
                <select id="verdict" value={verdictFilter} onChange={(event) => setVerdictFilter(event.target.value)} className="field mt-2">
                  <option value="ALL">All verdicts</option>
                  <option value="APPROVE">Approved</option>
                  <option value="REQUEST_CHANGES">Changes requested</option>
                  <option value="COMMENT">Comment</option>
                </select>
                <label className="mt-4 block text-[14px] text-[var(--muted)]" htmlFor="repo">
                  Repository
                </label>
                <select id="repo" value={repoFilter} onChange={(event) => setRepoFilter(event.target.value)} className="field mt-2">
                  <option value="ALL">All repositories</option>
                  {uniqueRepos.map((repo) => (
                    <option key={repo} value={repo}>{repo}</option>
                  ))}
                </select>
              </form>
              <div className="rounded-[8px] bg-[var(--surface)] p-5">
                <h2 className="text-[20px] font-medium">Findings by severity</h2>
                <p className="mt-1 text-[14px] text-[var(--muted)]">Counted from the reviews in this list.</p>
                <SeverityChart reviews={filteredReviews} />
              </div>
            </section>
            <section>
              <h2 className="mb-4 text-[24px] font-medium">Recent reviews</h2>
              <ReviewsTable reviews={filteredReviews} onSelectReview={setSelectedReview} empty={empty} />
            </section>
          </>
        )}
      </main>

      {selectedReview && <ReviewDetail review={selectedReview} onClose={() => setSelectedReview(null)} />}
      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} />}
    </div>
  );
}
