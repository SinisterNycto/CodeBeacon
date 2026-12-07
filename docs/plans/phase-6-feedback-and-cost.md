# Feedback and cost implementation plan

**Goal:** Say whether the reviews are wanted and what they cost. Each inline comment's 👍, 👎 and resolved state is read back from GitHub and turned into an acceptance rate. Every model call is recorded with its provider, model, tokens, latency, outcome and estimated cost, and added up per review and per repository.

**Design decisions:**
- **Feedback is pulled, not pushed.** GitHub sends no webhook for reactions, and REST does not say whether a thread is resolved. One GraphQL query (`pullRequest.reviewThreads`) returns both. It runs when we already hear about the PR: at the start of a later review, when the PR is closed, and when a thread is resolved or unresolved. A scheduled poll was rejected: it would stop a serverless database from sleeping.
- **The unit is the comment on GitHub, not the saved finding.** Inline comments carry a hidden marker; the sync keeps one row per marked comment. Nothing has to be matched back to `Issue` rows, and a retry that saved different findings than it posted cannot corrupt the numbers.
- **Acceptance.** More 👍 than 👎 is accepted; more 👎 is rejected; resolved with no reaction either way is accepted; everything else is no signal. Rate = accepted / (accepted + rejected). The parts are returned with the rate, because "resolved" can also mean dismissed.
- **Cost is an estimate at list price**, not a bill (the free tiers charge nothing). It is computed when the call is recorded, from a price table with effective dates. An unknown model or missing usage gives no cost, never zero.
- **Backend and API only.** The charts belong to phase 7.

**Architecture:** A small wrapper around `ModelProvider` measures each call and adds it to a per-run collector held in `AsyncLocalStorage`, so the reviewer, verifier and engine keep their signatures. The worker saves the collected calls after the model work, whether it succeeded or threw. Feedback syncs are jobs on the existing review queue (`{ feedback: ... }` instead of `{ runId }`), so no second poller is added. `GET /api/insights` returns both summaries and `GET /api/reviews` gains a `usage` field per review, both limited to repositories the user can read.

**Tech Stack:** as before. No new dependencies.

**Spec:** `docs/roadmap.md`, "Phase 6: feedback and cost".

## Global Constraints

- Commit messages are lower case, one commit per finished task. Tests are written first; no network in `npm test`.
- Neither feature may fail or delay a review: recording calls and syncing during a review are best effort (logged, not thrown).
- No new GitHub permission. The `Pull request review thread` event subscription is optional; without it, resolved state arrives at the next review or at close.
- `BigInt` values (GitHub ids) never reach a JSON response.
- Prices, USD per 1M tokens (input / output), read from the vendors' pages on 2026-12-07:

| Model | Price | Note |
| --- | --- | --- |
| `openai/gpt-oss-120b` | 0.33 / 0.71 | Groq |
| `openai/gpt-oss-20b` | 0.17 / 0.36 | Groq |
| `gemini-3.8-flash` | 0.75 / 3.75 | 1.50 / 7.50 from 2027-01-01 |
| `gemini-3.5-flash-lite` | 0.30 / 2.50 | |
| `gemini-2.5-flash` | 0.30 / 2.50 | served by `gemini-3.5-flash-lite` since 2026-12-01 |

## Review Focus

- Two reviews running at once never mix up each other's calls. (Task 1 test)
- A review that fails halfway still records the calls it made, including the ones in flight when another file threw. (Task 2 tests)
- Gemini's thinking tokens are billed as output and are counted as output. (Task 1 test)
- A GraphQL error never wipes the stored comments of a PR. (Task 3 test)
- A human's comment, another bot's comment or an unmarked comment is never counted. (Task 3 test)
- A user cannot read insights for a repository GitHub does not show them. (Task 5 test)

---

### Task 1: measure and price a model call

**Files:**
- Create: `backend/src/model/pricing.ts`, `backend/src/model/pricing.test.ts`, `backend/src/model/meter.ts`, `backend/src/model/meter.test.ts`
- Modify: `backend/src/model/gemini.ts`, `backend/src/model/gemini.test.ts`

**Interfaces:**
- Produces (`pricing.ts`): `costUsd(model: string, usage: TokenUsage | null, at: Date): number | null`. The price in effect at `at` (UTC) wins.
- Produces (`meter.ts`): `CallRecord = { provider: string; model: string; purpose: 'review' | 'verify'; inputTokens: number | null; outputTokens: number | null; latencyMs: number; ok: boolean; costUsd: number | null }`; `meterProvider(inner, { provider, purpose }, { now? }): ModelProvider`; `collectCalls(into: CallRecord[], fn: () => Promise<T>): Promise<T>`. A thrown call is recorded with `ok: false`, no tokens, and rethrown unchanged. Outside `collectCalls` nothing is recorded.

- [ ] **Step 1: Write failing tests:** cost for a known model; the 2027 price applies from 2027-01-01; unknown model and null usage give null; the meter records tokens, latency and cost; a thrown error is recorded and rethrown as the same object; nothing is recorded outside a scope; two interleaved scopes keep their own calls; Gemini output tokens include `thoughtsTokenCount`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: measure tokens, latency and list-price cost of each model call`

### Task 2: record the calls of every run

**Files:**
- Create: `backend/prisma/migrations/4_feedback_cost/migration.sql`
- Modify: `backend/prisma/schema.prisma`, `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/review/engine.ts`, `backend/src/review/engine.test.ts`, `backend/src/queue/worker.ts`, `backend/src/queue/worker.test.ts`, `backend/src/index.ts`

**Schema** (both tables in this one migration):

```prisma
// One request to a model, including failed ones: they are part of what a review cost.
model ModelCall {
  id           String    @id @default(cuid())
  runId        String
  provider     String
  model        String
  purpose      String
  inputTokens  Int?
  outputTokens Int?
  latencyMs    Int
  ok           Boolean
  costUsd      Float?
  createdAt    DateTime  @default(now())
  run          ReviewRun @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@index([runId])
}

// One of our inline comments as GitHub last showed it.
model BotComment {
  id         BigInt   @id // GitHub's review comment id
  repoName   String
  prNumber   Int
  path       String
  line       Int?
  severity   String
  thumbsUp   Int
  thumbsDown Int
  resolved   Boolean
  createdAt  DateTime
  syncedAt   DateTime

  @@index([repoName, prNumber])
}
```

**Interfaces:**
- Produces (`Store`): `recordModelCalls(runId: string, calls: CallRecord[]): Promise<void>`.
- `reviewFiles`: when one file throws, the calls already in flight are awaited before the error propagates.
- Worker: `reviewFiles` runs inside `collectCalls`; the calls are saved in a `finally`; a failed save is logged and ignored.
- `index.ts`: the primary and fallback providers are wrapped with purpose `review` (the same wrapped object when they are the same provider, which the fallback logic depends on); the verifier gets its own wrapper with purpose `verify`.

- [ ] **Step 1: Write failing tests:** store contract (calls are saved with their run); engine waits for in-flight files before rejecting; worker saves calls for a finished run and for a run that throws; a failing `recordModelCalls` leaves the run `done`.
- [ ] **Step 2:** Add the migration, apply it to the test and local databases, implement.
- [ ] **Step 3: Commit** `feat: store every model call of a review run`

### Task 3: read reactions and resolved threads from GitHub

**Files:**
- Create: `backend/src/feedback/sync.ts`, `backend/src/feedback/sync.test.ts`
- Modify: `backend/src/review/summary.ts` (`FINDING_MARKER`), `backend/src/review/publish.ts`, `backend/src/review/publish.test.ts`, `backend/src/github.ts`, `backend/src/github.test.ts`, `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/testing/fakeGithub.ts`, `backend/src/store.test.ts`

**Interfaces:**
- `FINDING_MARKER = '<!-- codebeacon:finding -->'`, appended to each inline comment body.
- Produces (`github.ts`): `listFindingComments(octokit, owner, repo, pullNumber): Promise<FindingComment[]>` where `FindingComment = { id: bigint; path: string; line: number | null; severity: Severity; thumbsUp: number; thumbsDown: number; resolved: boolean; createdAt: Date }`. Pages through all threads; takes a thread's first comment only if a bot wrote it and it carries the marker. Uses `fullDatabaseId` (comment ids are past 32 bits). Any GraphQL `errors` throws; a rate limit error carries `status: 429`.

```graphql
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          comments(first: 1) {
            nodes {
              fullDatabaseId path line originalLine body createdAt
              author { __typename }
              up: reactions(content: THUMBS_UP) { totalCount }
              down: reactions(content: THUMBS_DOWN) { totalCount }
            }
          }
        }
      }
    }
  }
}
```

- Produces (`Store`): `saveBotComments(repoName, prNumber, comments, syncedAt): Promise<void>`: the PR's rows become exactly this list (deleted comments stop counting).
- Produces (`sync.ts`): `syncFeedback({ github, store, now? }, { installationId, repoName, prNumber }, octokit?): Promise<number | null>`. Null, with no GitHub call, when we never reported a finding on the PR.

- [ ] **Step 1: Write failing tests:** published bodies carry the marker; the GitHub client pages, filters and maps; GraphQL errors throw; store contract for replace semantics; sync skips a PR with no findings and saves nothing when GitHub throws.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: read reactions and resolved threads on our review comments`

### Task 4: when to sync

**Files:**
- Modify: `backend/src/webhook.ts`, `backend/src/webhook.test.ts`, `backend/src/queue/reviewQueue.ts`, `backend/src/queue/reviewQueue.test.ts`, `backend/src/queue/worker.ts`, `backend/src/queue/worker.test.ts`

**Interfaces:**
- `ReviewQueue.enqueueFeedback(target: FeedbackTarget): Promise<void>` sends `{ feedback: target }` on the review queue and wakes the worker.
- `ReviewJobData = { runId: string } | { feedback: FeedbackTarget }`.
- Webhook: `pull_request` `closed`, and `pull_request_review_thread` `resolved` / `unresolved`, enqueue a sync and answer 202. Duplicates are harmless, so there is no delivery bookkeeping.
- Worker: a feedback job syncs; a transient error with retries left is rethrown and the worker woken later; anything else is logged and the job ends. A review run also syncs the PR before reviewing, best effort.

- [ ] **Step 1: Write failing tests** for each line above.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: sync feedback on close, on resolved threads and before a new review`

### Task 5: acceptance and cost in the API

**Files:**
- Create: `backend/src/feedback/rate.ts`, `backend/src/feedback/rate.test.ts`, `backend/src/model/usage.ts`, `backend/src/model/usage.test.ts`
- Modify: `backend/src/types.ts`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/routes/reviews.ts`, `backend/src/routes/routes.test.ts`

**Interfaces:**
- `feedbackStats(comments) -> { comments, accepted, rejected, noSignal, acceptanceRate: number | null, thumbsUp, thumbsDown, resolved }`.
- `reviewUsage(calls, run) -> { calls, inputTokens, outputTokens, costUsd: number | null, unpricedCalls, modelMs, runMs: number | null, models: string[] } | null`. `modelMs` adds up the calls (files run in parallel, so it can exceed `runMs`, the last attempt's wall time). Null when there are no calls. `unpricedCalls` counts successful calls without a cost.
- `Store.feedbackStats(repoNames)`, `Store.usageStats(repoNames) -> { reviews, calls, failedCalls, inputTokens, outputTokens, costUsd: number, unpricedCalls, byModel: Array<{ provider, model, calls, inputTokens, outputTokens, costUsd: number | null, avgLatencyMs }> }`.
- `Store.listReviews` returns each review with `usage`.
- `GET /api/insights?repo=` -> `{ feedback, usage }`, with the same 404 rule as `/api/reviews`.

- [ ] **Step 1: Write failing tests:** the acceptance table (each branch, and a null rate with no signal); usage totals with a failed and an unpriced call; store contract; route returns only readable repos, 404 for another repo, and `/api/reviews` serialises.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: report acceptance rate and model cost in the api`

### Task 6: docs

**Files:**
- Modify: `docs/design.md`, `docs/migrations.md`, `docs/roadmap.md`, `README.md`

- [ ] **Step 1:** `docs/design.md`: a "Feedback and cost" section (the decisions above) and known limits: reactions added after the last sync are missed; anyone who can react on a public repo is counted; calls of a process killed mid-review are lost; the cost is list price and ignores caching discounts.
- [ ] **Step 2:** `docs/migrations.md`: `4_feedback_cost` adds two tables, deletes nothing.
- [ ] **Step 3:** `README.md`: the feature in a few lines, the optional event, and a note under the evaluation table that `gemini-2.5-flash` is served by `gemini-3.5-flash-lite` since 2026-12-01, so that row no longer describes what the id returns.
- [ ] **Step 4: Commit** `docs: explain feedback tracking and cost accounting`

## Verification

- `cd backend && TEST_DATABASE_URL=postgresql://swastiknegi@localhost:5432/codebeacon_test npm test`, `npm run typecheck`, `npm run build`, and the smoke eval as CI runs it.
- With the owner's go-ahead: one real run on `SinisterNycto/pr-test` (react, resolve, close, then read the numbers).
