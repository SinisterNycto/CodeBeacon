"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Settings } from "lucide-react";
import { SignInButton, UserButton, useClerk, useUser } from "@clerk/nextjs";
import SettingsPanel from "@/components/SettingsPanel";
import { ThemeToggle } from "@/components/ThemeToggle";

type Account = "loading" | "not_linked" | "linked" | "error";

async function loadAccount(): Promise<Account> {
  try {
    const res = await fetch("/api/me", { cache: "no-store" });
    const body = await res.json().catch(() => null);
    if (res.status === 403 && body?.error === "github_not_linked") return "not_linked";
    if (res.ok && body?.githubLogin) return "linked";
  } catch (error) {
    console.error("Failed to load account:", error);
  }
  return "error";
}

/** Header, sign-in and the GitHub link, shared by every dashboard page. */
export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { isSignedIn, user, isLoaded } = useUser();
  const { openUserProfile } = useClerk();
  const [account, setAccount] = useState<Account>("loading");
  const [showSettings, setShowSettings] = useState(false);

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

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--ink)]">
      <header className="border-b border-[var(--line)]">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link href="/" className="text-[20px] font-medium tracking-[-0.03em]">
            CodeBeacon
          </Link>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            {isLoaded && !isSignedIn && (
              <SignInButton mode="modal">
                <button className="btn btn-primary" type="button">Sign in</button>
              </SignInButton>
            )}
            {isSignedIn && (
              <>
                <button type="button" onClick={() => setShowSettings(true)} className="icon-btn" aria-label="Open alert settings">
                  <Settings className="h-4 w-4" />
                </button>
                <UserButton />
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1200px] flex-col gap-8 px-6 py-10">
        {isLoaded && !isSignedIn && <p className="text-[16px]">Sign in with GitHub to load reviews.</p>}
        {(!isLoaded || (isSignedIn && account === "loading")) && <p className="text-[16px] text-[var(--muted)]">Loading your account.</p>}
        {isSignedIn && account === "not_linked" && (
          <section className="panel p-6">
            <h1 className="text-[24px] font-medium">Connect GitHub</h1>
            <p className="mt-2 max-w-[48ch] text-[16px] leading-[1.5]">
              Connect the GitHub account on your sign-in to see reviews for repositories you can read.
            </p>
            <button type="button" onClick={() => openUserProfile()} className="btn btn-primary mt-5">
              Connect GitHub
            </button>
          </section>
        )}
        {isSignedIn && account === "error" && <p className="text-[16px]">The account did not load. Refresh the page.</p>}
        {isSignedIn && account === "linked" && children}
      </main>

      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} />}
    </div>
  );
}
