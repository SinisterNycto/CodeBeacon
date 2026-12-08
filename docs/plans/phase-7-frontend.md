# Frontend revamp implementation plan

**Goal:** Show what a reader can use. The dashboard starts from the repositories a user can read, lists their pull requests with the status of each run, opens a review next to the diff it was made on, shows how often comments are accepted, and shows the config a repository is reviewed with. The landing page claims only what the code does.

**Design decisions:**
- **No cost in the product.** Readers don't pay for model calls and public repositories are visible to anyone signed in. Cost stays in the database for the operator. Task 3's daily cost series and the cost parts of tasks 6 and 7 were built and then removed; the overview leads with the latest reviews instead.
- **Extend the current design, don't replace it.** The colour tokens, type, buttons and layout of the redesigned landing page and dashboard stay. New screens use them.
- **The diff is fetched, never stored.** `GET /api/reviews/:id/diff` asks GitHub to compare the reviewed commit with its base (the previous reviewed commit for an incremental review, otherwise the pull request's base). No source code is kept in the database. If GitHub can no longer compare them (force-push, app removed), the page says so and still lists the findings.
- **Repo config is read-only.** It lives in `.codebeacon.yml`; editing it from the dashboard would need `contents: write`. The dashboard shows the effective settings and their problems, and links to the file on GitHub.
- **No verdicts in the interface.** The stored verdict is derived from severities, and the bot only ever posts a comment. Showing "Approved" would be false, so the verdict filter and labels go. Severity counts take their place.
- **Run errors stay on the server.** Anyone with a GitHub account can see a public repository's runs, so the API returns a reason from a fixed list, never the stored error text.
- **Poll only while something is pending.** The old dashboard asked every 30 seconds, which keeps a serverless database awake. It now refreshes on a timer only while a run is queued or running.

**Architecture:** New read-only routes in `backend/src/routes/`, each behind the existing readable-repository check, and a few store queries mirrored in `testing/fakeStore.ts`. The frontend keeps one-line `proxy()` route handlers. Pages: `/dashboard` (repositories, totals, charts), `/dashboard/repo?name=owner/name` (pull requests, config), `/dashboard/review/[id]` (findings and diff). Logic worth testing (patch parsing, status labels, number formatting) lives in `frontend/src/lib/` as plain functions.

**Tech Stack:** as before. Frontend gains `tsx` as a dev dependency to run `node:test`.

**Spec:** `docs/roadmap.md`, "Phase 7: frontend revamp".

## Global Constraints

- Commit messages are lower case, one commit per finished task. Backend and `frontend/src/lib` tests are written first; no network in `npm test`.
- No schema change and no new GitHub permission.
- Every new route answers 404, not 403, for a repository the user cannot read, so it does not confirm the repository exists.
- `BigInt` values never reach a JSON response.
- Text from GitHub or the model is rendered as text, never as HTML.
- Pages work at 390, 768 and 1440 pixels wide, in light and dark.

## Review Focus

- A user cannot reach another repository's pulls, review, diff or config by guessing a name or id. (Tasks 1 to 3 tests)
- A failed run's error text never appears in a response. (Task 1 test)
- A review whose commits GitHub cannot compare still renders its findings. (Tasks 2 and 6)
- A repository with only failed or queued runs is listed. (Task 1 test)
- An unknown cost shows as "not priced", never as $0.00. (Tasks 4 and 7 tests)

---

### Task 1: repositories and pull requests with run status

**Files:**
- Create: `backend/src/routes/repos.ts`, `backend/src/routes/repos.test.ts`, `backend/src/activity.ts`, `backend/src/activity.test.ts`
- Modify: `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/routes/reviews.ts`, `backend/src/routes/api.ts`

**Interfaces:**
- `reviewedRepos()` also returns repositories that only have runs.
- `Store.repoActivity(repoNames): Promise<RepoSummary[]>` where `RepoSummary = { repoName: string; pullRequests: number; reviews: number; lastActivityAt: Date | null }`.
- `Store.listPulls(repoName, limit = 50): Promise<PullSummary[]>`, newest activity first, where `PullSummary = { prNumber; title; author; reviews: number; findings: number; latestReviewId: string | null; run: { status; reason: RunReason | null; trigger; commitSha; queuedAt; finishedAt } | null }`.
- `runReason(status, error): RunReason | null` with `RunReason = 'daily_limit' | 'pr_closed' | 'draft' | 'superseded' | 'no_reviewable_files' | 'retrying' | 'error'`.
- `GET /api/repos` returns `RepoSummary[]` (it returned names before). `GET /api/pulls?repo=` returns `PullSummary[]`.

- [ ] **Step 1: Write failing tests:** store contract (a runs-only repository is listed; one row per pull request with its latest run; reviews without a run still appear); reason mapping never passes unknown text through; route 404s for an unreadable or missing `repo`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: list repositories and pull requests with their run status`

### Task 2: one review and the diff it was made on

**Files:**
- Create: `backend/src/review/diff.ts`, `backend/src/review/diff.test.ts`
- Modify: `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/routes/reviews.ts`, `backend/src/routes/api.ts`, `backend/src/app.ts`, `backend/src/app.test.ts`, `backend/src/index.ts`

**Interfaces:**
- `Store.getReview(id): Promise<ReviewWithUsage | null>`.
- `reviewDiff(github, review): Promise<ReviewDiff>` where `ReviewDiff = { available: boolean; files: Array<{ filename: string; patch: string | null }> }`, limited to files that have findings.
- `GET /api/reviews/:id` and `GET /api/reviews/:id/diff`. A GitHub failure answers `{ available: false, files: [] }` and is logged.

- [ ] **Step 1: Write failing tests:** incremental review compares from its `baseSha`; full review compares from the pull request's base; only files with findings are returned; no installation id, a null comparison and a thrown request give `available: false`; another repository's review id is a 404.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: serve one review with the diff it was made on`

### Task 3: cost over time and repository config

**Files:**
- Modify: `backend/src/model/usage.ts`, `backend/src/model/usage.test.ts`, `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/routes/reviews.ts`, `backend/src/routes/repos.ts`, `backend/src/routes/repos.test.ts`

**Interfaces:**
- `Store.dailyUsage(repoNames, since): Promise<DailyUsage[]>` where `DailyUsage = { date: string; calls: number; costUsd: number | null }`, UTC days, oldest first.
- `GET /api/insights` gains `daily` for the last 30 days.
- `GET /api/config?repo=` returns `{ found: boolean; path: string; config: RepoConfig; warnings: string[] }`, read from the default branch. A GitHub failure is a 502 `config_unavailable`.

- [ ] **Step 1: Write failing tests:** calls are grouped by UTC day; a day with only unpriced calls has `costUsd: null`; missing file gives the defaults with `found: false`; unreadable repository is a 404.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: serve daily cost and the repository review config`

### Task 4: frontend lint, tests and shared helpers

**Files:**
- Create: `frontend/src/lib/patch.ts`, `frontend/src/lib/patch.test.ts`, `frontend/src/lib/format.ts`, `frontend/src/lib/format.test.ts`
- Modify: `frontend/src/components/ThemeToggle.tsx`, `frontend/src/types.ts`, `frontend/package.json`, `.github/workflows/ci.yml`

**Interfaces:**
- `parsePatch(patch): Array<{ kind: 'hunk' | 'add' | 'del' | 'context'; text: string; oldLine: number | null; newLine: number | null }>`.
- `formatCost(usd: number | null): string`, `formatRate(rate: number | null): string`, `runLabel(run): string`.

- [ ] **Step 1: Write failing tests** for the three helpers and the parser (two hunks, "no newline at end of file", a one-line hunk header).
- [ ] **Step 2:** Implement, fix the lint error, add `npm test` and `npm run lint` to the frontend CI job.
- [ ] **Step 3: Commit** `ci: lint and test the frontend`

### Task 5: repository dashboard

**Files:**
- Create: `frontend/src/app/api/pulls/route.ts`, `frontend/src/app/dashboard/layout.tsx`, `frontend/src/app/dashboard/repo/page.tsx`, `frontend/src/components/RepoList.tsx`, `frontend/src/components/PullsTable.tsx`
- Modify: `frontend/src/app/dashboard/page.tsx`
- Delete: `frontend/src/components/ReviewsTable.tsx`

The layout owns the header, sign-in, GitHub linking and the settings panel, so every dashboard page shares them. Every list has loading, empty and failed states.

- [ ] **Step 1:** Build, then check against the local backend.
- [ ] **Step 2: Commit** `feat: start the dashboard from repositories and their pull requests`

### Task 6: review page with the diff

**Files:**
- Create: `frontend/src/app/api/reviews/[id]/route.ts`, `frontend/src/app/api/reviews/[id]/diff/route.ts`, `frontend/src/app/dashboard/review/[id]/page.tsx`, `frontend/src/components/DiffView.tsx`
- Delete: `frontend/src/components/ReviewDetail.tsx`

Findings sit under the line they point at. A finding whose line is not in the shown diff is listed under its file. The page shows the review's model, tokens, time and estimated cost.

- [ ] **Step 1:** Build and check.
- [ ] **Step 2: Commit** `feat: show a review next to its diff`

### Task 7: acceptance and cost charts, repository config

**Files:**
- Create: `frontend/src/app/api/insights/route.ts`, `frontend/src/app/api/config/route.ts`, `frontend/src/components/Insights.tsx`, `frontend/src/components/RepoConfig.tsx`
- Modify: `frontend/src/app/dashboard/page.tsx`, `frontend/src/app/dashboard/repo/page.tsx`

The acceptance rate is shown with its parts and the number of comments behind it. Cost is labelled as an estimate at list price.

- [ ] **Step 1:** Build and check, including a repository with no data.
- [ ] **Step 2: Commit** `feat: chart acceptance and cost, and show repository config`

### Task 8: landing page copy

**Files:**
- Modify: `frontend/src/app/page.tsx`, `README.md`

Check every sentence against the code. Add the measured result: on 50 real bugs put back into pull requests, the shipped configuration caught 45 and also flagged 23 of the 50 correct fixes. Say who can ask for a review precisely (owner, member or collaborator). The README title stops calling the project an agent; the rest of the README is phase 8.

- [ ] **Step 1:** Edit, view at three widths.
- [ ] **Step 2: Commit** `docs: make the landing page claims match the code`
