"use client";

import Link from "next/link";
import { SignInButton, useAuth } from "@clerk/nextjs";
import { ThemeToggle } from "@/components/ThemeToggle";

const INSTALL =
  process.env.NEXT_PUBLIC_GITHUB_APP_URL || "https://github.com/apps/codebeacon-by-swastik";

function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="11" cy="11" r="2" fill="currentColor" />
    </svg>
  );
}

function InstallButton({ className = "" }: { className?: string }) {
  return (
    <a className={`btn btn-primary ${className}`} href={INSTALL} target="_blank" rel="noreferrer">
      Install the GitHub App
    </a>
  );
}

export default function LandingPage() {
  const { userId, isLoaded } = useAuth();
  const signedIn = Boolean(isLoaded && userId);

  return (
    <div className="bg-[var(--bg)] text-[var(--ink)]">
      <a href="#top" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:bg-[var(--bg)] focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="fixed inset-x-0 top-0 z-10 h-[72px] border-b border-[var(--line)] bg-[var(--bg)]">
        <div className="mx-auto flex h-full max-w-[1200px] items-center justify-between px-6">
          <Link href="/" className="flex items-center gap-2 text-[20px] font-medium tracking-[-0.03em]">
            <Mark />
            CodeBeacon
          </Link>
          <nav className="hidden items-center gap-8 text-[15px] md:flex">
            <a className="link" href="#runs">Runs</a>
            <a className="link" href="#files">Files</a>
            <a className="link" href="#results">Results</a>
            <a className="link" href="#questions">Questions</a>
            {!isLoaded ? (
              <span className="text-[15px] text-[var(--muted)]">Sign in</span>
            ) : signedIn ? (
              <Link className="link" href="/dashboard">Dashboard</Link>
            ) : (
              <SignInButton mode="modal" forceRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard">
                <button className="link bg-transparent" type="button">Sign in</button>
              </SignInButton>
            )}
          </nav>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <InstallButton />
          </div>
        </div>
      </header>

      <main id="top">
        <section className="flex flex-col px-6 pb-20 pt-[120px]">
          <div className="mx-auto flex w-full max-w-[880px] flex-col items-center text-center">
            <p className="text-[14px] text-[var(--muted)]">Draft pull requests are skipped.</p>
            <h1 className="mt-4 max-w-[16ch] text-[40px] font-medium leading-[1.02] tracking-[-0.04em] md:text-[72px]">
              Code review on GitHub
            </h1>
            <p className="mt-4 max-w-[52ch] text-[18px] leading-[1.5] text-[var(--muted)] md:text-[20px]">
              CodeBeacon asks a language model to review each changed file, then posts what it finds on that line in the pull request.
            </p>
            <div className="mt-7 flex flex-col items-center gap-3 sm:flex-row">
              <InstallButton />
              {signedIn ? (
                <Link className="btn btn-secondary" href="/dashboard">See the reviews</Link>
              ) : null}
            </div>
          </div>

          <div className="mx-auto mt-10 w-full max-w-[880px]">
            <ReviewWindow />
          </div>
        </section>

        <section id="runs" className="bg-[var(--band)] px-6 py-24">
          <div className="mx-auto grid max-w-[1200px] gap-12 md:grid-cols-[0.8fr_1.2fr]">
            <div>
              <h2 className="text-[32px] font-medium tracking-[-0.03em] md:text-[40px]">How a run works</h2>
              <p className="mt-4 max-w-[36ch] text-[16px] leading-[1.6] text-[var(--muted)]">
                GitHub calls the app. The review is queued, then posted back on the pull request.
              </p>
            </div>
            <ol className="grid gap-8">
              <li>
                <p className="font-mono text-[14px] text-[var(--muted)]">01</p>
                <h3 className="mt-2 text-[20px] font-medium">Check the webhook</h3>
                <p className="mt-2 max-w-[48ch] text-[16px] leading-[1.6]">
                  The signature is verified. A duplicate delivery or a commit already reviewed is not queued again.
                </p>
              </li>
              <li>
                <p className="font-mono text-[14px] text-[var(--muted)]">02</p>
                <h3 className="mt-2 text-[20px] font-medium">Review one file at a time</h3>
                <p className="mt-2 max-w-[48ch] text-[16px] leading-[1.6]">
                  Each file gets the patch and the surrounding lines. Lockfiles, generated files, and vendored code are left out.
                </p>
              </li>
              <li>
                <p className="font-mono text-[14px] text-[var(--muted)]">03</p>
                <h3 className="mt-2 text-[20px] font-medium">Post the comment and the check</h3>
                <p className="mt-2 max-w-[48ch] text-[16px] leading-[1.6]">
                  The bot posts a comment review and a check run. On the next push it edits the same summary comment.
                </p>
              </li>
            </ol>
          </div>
        </section>

        <section id="files" className="bg-[var(--surface)] px-6 py-24">
          <div className="mx-auto max-w-[1200px]">
            <h2 className="text-[32px] font-medium tracking-[-0.03em] md:text-[40px]">Files a review skips</h2>
            <p className="mt-4 max-w-[52ch] text-[16px] leading-[1.6] text-[var(--muted)]">
              When a review is posted, its summary comment names the skipped files and why.
            </p>
            <div className="mt-12 grid gap-6 md:grid-cols-3">
              <article className="rounded-[8px] bg-[var(--bg)] p-6">
                <h3 className="text-[20px] font-medium">Drops lockfiles</h3>
                <p className="mt-3 text-[16px] leading-[1.6]">npm, Cargo, Go, Poetry, and the other lockfiles are not sent to the model.</p>
              </article>
              <article className="rounded-[8px] bg-[var(--bg)] p-6">
                <h3 className="text-[20px] font-medium">Drops generated output</h3>
                <p className="mt-3 text-[16px] leading-[1.6]">Build folders, minified files, and protobuf output stay out of the review.</p>
              </article>
              <article className="rounded-[8px] bg-[var(--bg)] p-6">
                <h3 className="text-[20px] font-medium">Reads a repo config</h3>
                <p className="mt-3 text-[16px] leading-[1.6]">A `.codebeacon.yml` file on the base commit can ignore paths and set a severity threshold.</p>
              </article>
            </div>
          </div>
        </section>

        <section className="bg-[var(--ink)] px-6 py-28 text-[var(--bg)]">
          <div className="mx-auto max-w-[1200px]">
            <p className="max-w-[18ch] text-[40px] font-medium leading-[1.05] tracking-[-0.04em] md:text-[64px]">
              It posts a comment. It never posts an approval.
            </p>
            <p className="mt-6 max-w-[42ch] text-[18px] leading-[1.5] text-[var(--surface)]">
              The check run ends as success or neutral. A run that fails posts no review.
            </p>
          </div>
        </section>

        <section id="results" className="bg-[var(--band)] px-6 py-24">
          <div className="mx-auto grid max-w-[1200px] gap-12 md:grid-cols-[0.8fr_1.2fr]">
            <div>
              <h2 className="text-[32px] font-medium tracking-[-0.03em] md:text-[40px]">How often it is right</h2>
              <p className="mt-4 max-w-[40ch] text-[16px] leading-[1.6] text-[var(--muted)]">
                50 real bugs from open-source Python and JavaScript projects were put back as pull requests. The same 50
                correct fixes were reviewed too.
              </p>
            </div>
            <div>
              <dl className="grid gap-8 sm:grid-cols-2">
                <div>
                  <dt className="text-[16px] text-[var(--muted)]">Bugs it pointed at</dt>
                  <dd className="mt-2 font-mono text-[48px] leading-none">45 of 50</dd>
                </div>
                <div>
                  <dt className="text-[16px] text-[var(--muted)]">Correct fixes it also flagged</dt>
                  <dd className="mt-2 font-mono text-[48px] leading-none">23 of 50</dd>
                </div>
              </dl>
              <p className="mt-8 max-w-[56ch] text-[16px] leading-[1.6]">
                Read its comments as questions to check, not verdicts. Measured with gpt-oss-120b, one run per case.
              </p>
              <a
                className="link mt-2 inline-flex min-h-[44px] items-center underline underline-offset-4"
                href="https://github.com/SinisterNycto/CodeBeacon#6-evaluation"
                target="_blank"
                rel="noreferrer"
              >
                Method and every model tried
              </a>
            </div>
          </div>
        </section>

        <section id="questions" className="px-6 py-24">
          <div className="mx-auto grid max-w-[1200px] gap-10 md:grid-cols-[0.7fr_1.3fr]">
            <h2 className="text-[32px] font-medium tracking-[-0.03em] md:text-[40px]">Questions</h2>
            <dl className="divide-y divide-[var(--line)]">
              <div className="py-6">
                <dt className="text-[20px] font-medium">Who can open the dashboard?</dt>
                <dd className="mt-2 max-w-[58ch] text-[16px] leading-[1.6] text-[var(--muted)]">
                  Someone signed in with GitHub. They see reviews only for repositories GitHub says they can read.
                </dd>
              </div>
              <div className="py-6">
                <dt className="text-[20px] font-medium">What starts a review?</dt>
                <dd className="mt-2 max-w-[58ch] text-[16px] leading-[1.6] text-[var(--muted)]">
                  A pull request opened, updated, or marked ready. The owner, a member, or a collaborator can also comment @codebeacon review for a full pass.
                </dd>
              </div>
              <div className="py-6">
                <dt className="text-[20px] font-medium">Where do findings go?</dt>
                <dd className="mt-2 max-w-[58ch] text-[16px] leading-[1.6] text-[var(--muted)]">
                  On the pull request, as inline comments, a summary comment, and a check run. The dashboard shows the same reviews next to their diff.
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--line)] bg-[var(--surface)] px-6 py-16">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start gap-8">
          <p className="max-w-[16ch] text-[40px] font-medium leading-[1.05] tracking-[-0.04em]">
            Install it on a repository.
          </p>
          <InstallButton />
          <div className="flex w-full flex-wrap items-center justify-between gap-4 text-[14px] text-[var(--muted)]">
            <span className="flex items-center gap-2 text-[var(--ink)]">
              <Mark /> CodeBeacon
            </span>
            <span>© 2026 CodeBeacon</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

function ReviewWindow() {
  return (
    <div className="review-window is-playing w-full rounded-[12px] border border-[var(--line)] bg-white text-left text-[14px] text-[#0b0c0e] dark:bg-[#17181a] dark:text-[#eef0f3]">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
        <p className="font-mono text-[13px]">src/auth/session.ts</p>
        <p className="review-status relative h-5 min-w-[9.5rem] text-right text-[13px] text-[var(--muted)]">
          <span className="review-reading">Reading the patch</span>
          <span className="review-posted">Comment posted</span>
        </p>
      </div>
      <div className="grid md:grid-cols-[1.2fr_0.8fr]">
        <pre className="overflow-hidden px-4 py-4 font-mono text-[13px] leading-7">
          <div className="review-line review-line-1 px-2 text-[var(--muted)]">  const token = readCookie(req);</div>
          <div className="review-line review-line-2 bg-[var(--removed)] px-2">- if (!token) return null;</div>
          <div className="review-line review-line-3 bg-[var(--added)] px-2">+ if (!token || token.length &lt; 20) return null;</div>
          <div className="review-line review-line-4 px-2 text-[var(--muted)]">  return verify(token);</div>
          <div className="review-line review-line-5 px-2 text-[var(--muted)]">{"}"}</div>
        </pre>
        <div className="review-comment border-t border-[var(--line)] px-4 py-4 md:border-t-0 md:border-l">
          <p className="text-[13px] text-[var(--muted)]">codebeacon</p>
          <p className="mt-2 leading-6">Tokens under 20 characters are now rejected. Check that no valid session token is that short.</p>
        </div>
      </div>
    </div>
  );
}
