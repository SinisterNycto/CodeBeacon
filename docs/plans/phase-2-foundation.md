# Foundation implementation plan

**Goal:** A webhook delivery becomes a durable job before GitHub gets its response, a worker reviews it with retries, every run has a visible status, and a failed model call is never saved or posted as a review. The backend is TypeScript, logs are structured, and `docker compose up` works from a fresh clone.

**Architecture:** The webhook verifies the signature, then calls `reviewQueue.enqueue()`. In one Postgres transaction the store takes an advisory lock for the installation, rejects duplicate deliveries (`X-GitHub-Delivery`) and already-handled commits, checks the daily cap, inserts a `ReviewRun` row with status `queued`, and inserts the pg-boss job through a small adapter that runs pg-boss's SQL on the same Prisma transaction. Only after the commit does the handler answer `202`. A pg-boss worker in the same process claims the job, moves the run to `running`, reviews, and in one transaction saves the `Review` and marks the run `done`. Transient errors (429, 5xx, network) put the run back to `queued` and let pg-boss retry with exponential backoff; anything else, or the last retry, marks it `failed`. Nothing is posted to GitHub for a failed run.

**Tech Stack:** Node 22, TypeScript 5 (ESM, `module: NodeNext`, `strict`), `tsx` to run tests and dev, `tsc` to build `dist/`. Express 4, Prisma 5 + Postgres, `pg-boss` 12 (its own `pgboss` schema in the same database), `pino` + `pino-http`, `node:test`. Docker multi-stage on `node:22-alpine`.

**Spec:** `docs/roadmap.md`, "Phase 2: foundation", plus the phase 2 items carried over in the owner's notes: atomic daily cap, cache denials for repos without an installation, review status, frontend Docker build arg.

## Global Constraints

- Commit messages are lower case (`fix: ...`, `feat: ...`), one commit per finished step group, never one commit at the end.
- Backend source is TypeScript under `src/`, ESM with `.js` extensions in relative imports. `strict: true`; no `any` except at library boundaries (pg-boss `rows`, Prisma raw results), each with a comment.
- Tests stay `node:test` + `node:assert/strict`, next to the code as `*.test.ts`. Test script: `node --import tsx --test --test-concurrency=1 "src/**/*.test.ts"` (one file at a time, because two files share the test database). `npm run typecheck` (`tsc --noEmit`) must pass; CI runs it.
- Production runs compiled JavaScript (`node dist/index.js`), not `tsx`.
- Every dependency is injected, as in phase 1. Every module that logs takes a `logger` (pino `Logger`); tests pass a silent one. No `console.*` left in `src/`.
- Statuses are exactly `queued | running | done | failed | skipped`. `skipped` covers "over the daily cap" and "empty diff", which are neither a failure nor a review.
- A run that is not `done` never has a `Review` row and never posts to GitHub.
- New optional backend env: `LOG_LEVEL` (default `info`), `REVIEW_CONCURRENCY` (default `2`), `QUEUE_POLL_INTERVAL_SECONDS` (default `600`), `QUEUE_RETRY_LIMIT` (default `3`), `QUEUE_RETRY_DELAY_SECONDS` (default `30`).
- Neon free tier: the queue must not keep the database awake. The worker is woken in-process right after an enqueue and after each retry delay, so polling is only a backstop for jobs that survive a restart. pg-boss's own timers (supervise, monitor, queue cache) run every 15 minutes. LISTEN/NOTIFY stays off (it needs a pinned connection and doesn't work through Neon's pooler).

## Review Focus

- Two deliveries for the same commit arrive at the same moment (`opened` and a redelivery, or two webhooks racing): exactly one run and one job exist. (Task 3 Postgres contract test)
- Ten deliveries for one installation arrive together with a cap of 2: exactly 2 runs are `queued`, 8 are `skipped`. (Task 3 Postgres contract test)
- pg-boss insert fails inside the enqueue transaction: no `ReviewRun` row is left behind, GitHub gets a 500 and its redelivery succeeds. (Task 5 Postgres test)
- Gemini returns 429 on the first attempt and succeeds on the second: one review is posted, the run ends `done` with `attempts = 2`. (Task 5 test)
- The model returns unparseable output twice: the run is `failed`, nothing is posted, no `Review` row. (Task 4 + Task 5 tests)
- The process dies while a run is `running`: pg-boss expires the job and retries it; the run returns to `running` and finishes. (Task 5: expiry configured; checked by hand in Task 7)
- A delivery for a commit whose earlier run `failed` or was `skipped` re-queues that same run instead of being dropped as a duplicate. (Task 3 test)

---

### Task 1: backend to TypeScript

**Files:**
- Create: `backend/tsconfig.json`, `backend/tsconfig.build.json`, `backend/src/types.ts`
- Rename: every `backend/src/**/*.js` to `.ts` (code and tests), `backend/src/db.js` folded into `index.ts`
- Modify: `backend/package.json` (`"type": "module"`, scripts, `engines.node >=22.12`, add `typescript`, `tsx`, `@types/node`, `@types/express`), `.github/workflows/ci.yml` (typecheck step)

**Interfaces:**
- Produces (`types.ts`): `Config` (return type of `loadConfig`), `Store` (the store interface, written out once; `createStore` and `createFakeStore` both return it), `Github`, `Reviewer`, `Mailer`, `ReviewResult = { summary: string; verdict: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; issues: ReviewIssue[] }`, `ReviewIssue = { file: string; line: number; severity: 'critical' | 'warning' | 'suggestion'; message: string }`, and an Express `Request` augmentation for `rawBody`, `clerkUserId`, `user`.
- Scripts: `test`, `typecheck` (`tsc --noEmit`), `build` (`tsc -p tsconfig.build.json`, excludes tests and `src/testing`), `start` (`node dist/index.js`), `dev` (`tsx watch src/index.ts`).

Pure conversion: no behaviour change, no test changes beyond types and imports.

- [ ] **Step 1:** Add tooling and tsconfigs (`target ES2023`, `module/moduleResolution NodeNext`, `strict`, `verbatimModuleSyntax`, `skipLibCheck`, `outDir dist`, `rootDir src`).
- [ ] **Step 2:** Convert leaf modules first (`config`, `safety`, `diffLines`, `store`, `testing/*`), then `github`, `reviewer`, `mailer`, `auth/*`, `routes/*`, `webhook`, `app`, `index`. `npm test` and `npm run typecheck` after each group.
- [ ] **Step 3:** `npm run build` produces `dist/index.js`; `node dist/index.js` with the local `.env` starts and `GET /healthz` returns 200.
- [ ] **Step 4:** CI backend job gains `npm run typecheck` and `npm run build`.
- [ ] **Step 5: Commit** `refactor: convert the backend to typescript`

### Task 2: structured logging

**Files:**
- Create: `backend/src/logger.ts`, `backend/src/logger.test.ts`, `backend/src/testing/logger.ts`
- Modify: `backend/src/app.ts`, `backend/src/webhook.ts`, `backend/src/github.ts`, `backend/src/reviewer.ts`, `backend/src/mailer.ts`, `backend/src/auth/repoAccess.ts`, `backend/src/index.ts`, `backend/package.json` (add `pino`, `pino-http`; dev `pino-pretty`)

**Interfaces:**
- Produces: `createLogger({ level }) -> Logger` (pino, redacts `req.headers.authorization`, `req.headers.cookie`, `req.headers["x-hub-signature-256"]`).
- Produces: `requestId(req) -> string`: `X-GitHub-Delivery` if present, else a valid incoming `X-Request-Id` (`/^[\w-]{1,128}$/`), else `randomUUID()`. `createApp` mounts `pino-http` with it as `genReqId`, echoes it as the `x-request-id` response header, and skips auto-logging for `/healthz`.
- Produces: `createTestLogger() -> { logger, lines: object[] }` (pino writing parsed JSON lines to an array).
- Consumes: every factory that logs gains `logger` in its deps.

- [ ] **Step 1: Write failing tests:** `webhook request logs carry the delivery id as reqId`; `x-request-id response header echoes the delivery id`; `an invalid x-request-id is replaced by a uuid`; `authorization header is redacted in request logs`; `/healthz is not logged`.
- [ ] **Step 2:** Run; expect failures. Implement; replace every `console.*` in `src/` (`grep -rn "console\." src` is empty). `dev` script pipes through `pino-pretty`.
- [ ] **Step 3: Commit** `feat: structured logging with pino and a request or delivery id`

### Task 3: review runs and atomic admission

**Files:**
- Create: `backend/prisma/migrations/2_review_runs/migration.sql`
- Modify: `backend/prisma/schema.prisma`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/types.ts`

**Interfaces:**
- Produces (schema): `ReviewRun { id, deliveryId String? @unique, installationId Int, repoName, prNumber, prTitle, prAuthor, prAuthorId Int?, commitSha, status String, attempts Int @default(0), error String?, queuedAt DateTime @default(now()), startedAt DateTime?, finishedAt DateTime?, reviewId String? @unique, review Review?, @@unique([repoName, prNumber, commitSha]), @@index([installationId, queuedAt]) }`; `Review` gains the back-relation `run ReviewRun?`.
- Produces (migration): creates `ReviewRun`; deletes legacy reviews whose summary is exactly `AI Review failed due to an internal error or parsing issue.` (their issues cascade).
- Produces (`Store`):
  - `admitRun(input: RunInput, { dailyLimit, since }, enqueue: (run: ReviewRun, db: QueueDb | null) => Promise<void>) -> Promise<{ outcome: 'queued' | 'duplicate' | 'skipped'; run: ReviewRun }>`. In one transaction: `pg_advisory_xact_lock(1, installationId)`; same `deliveryId` already stored → `duplicate`; a run for the same commit in `queued | running | done` → `duplicate`; runs for the installation with `queuedAt >= since` and status not `skipped` at the limit → insert or update as `skipped` with `error = 'daily_limit'`; otherwise insert, or re-queue an existing `failed | skipped` run for that commit (new `deliveryId`, `queuedAt = now`, `error = null`), then call `enqueue(run, db)` before committing. If `enqueue` throws, the transaction rolls back.
  - `QueueDb = { executeSql(text, values) -> Promise<{ rows }> }` over the Prisma transaction: pg-boss's own `fromPrisma(tx)` adapter. The fake store passes `null`.
  - `getRun(id) -> Promise<ReviewRun | null>`
  - `startRun(id) -> Promise<ReviewRun | null>` (`queued` → `running`, `attempts + 1`, `startedAt = now`; returns `null` if the run is not `queued` or `running`)
  - `requeueRun(id, error: string)`, `failRun(id, error: string)`, `skipRun(id, reason: string)`
  - `completeRun(id, review: NewReview) -> Promise<Review>` (one transaction: create the `Review` with issues, set run `done`, `reviewId`, `finishedAt`)
  - `countReviewsSince` and `findReview` are removed in Task 5, together with the old processor that still uses them (the run table replaces both).

- [ ] **Step 1: Write failing contract tests** (both stores): `first delivery is queued and enqueued once`; `same delivery id again -> duplicate, enqueue not called`; `new delivery for a done commit -> duplicate`; `new delivery for a failed commit re-queues the same run`; `at the daily limit -> skipped with daily_limit, enqueue not called`; `skipped runs do not count toward the limit`; `enqueue throwing leaves no run behind`; `startRun counts attempts and refuses a done run`; `completeRun saves the review and links it`.
- [ ] **Step 2: Write failing Postgres-only tests** (run when `TEST_DATABASE_URL` is set): `ten concurrent admits for one installation with limit 2 -> 2 queued, 8 skipped`; `two concurrent deliveries for one commit -> one queued, one duplicate`.
- [ ] **Step 3:** Schema change, generate `2_review_runs` with `prisma migrate diff` from the current schema, append the legacy cleanup `DELETE`. Verify on a throwaway database: `migrate deploy` then `migrate diff --exit-code` reports no drift.
- [ ] **Step 4:** Implement both stores; all tests pass, including Postgres with a local `codebeacon_test` database.
- [ ] **Step 5: Commit** `feat: add review runs with queued, running, done, failed and skipped states`

### Task 4: failures are errors, not reviews

**Files:**
- Create: `backend/src/errors.ts`, `backend/src/errors.test.ts`
- Modify: `backend/src/reviewer.ts`, `backend/src/reviewer.test.ts`

**Interfaces:**
- Produces: `isRetryable(error: unknown) -> boolean`: `true` for HTTP status 429 or 500–599 (Octokit `RequestError.status`, Gemini `GoogleGenerativeAIFetchError.status`), and for network errors (`ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`, `fetch failed`); `false` otherwise.
- Produces: `class ReviewParseError extends Error` (the model answered twice but neither answer was valid JSON).
- Produces: `reviewPRDiff(diff) -> Promise<ReviewResult>` throws instead of returning `FAILED_REVIEW`; `FAILED_REVIEW` is deleted. Fallback model behaviour is unchanged.

- [ ] **Step 1: Write failing tests:** `isRetryable` table (429, 503, 500 true; 400, 401, 404, 422 false; `fetch failed` true; `ReviewParseError` false); `unparseable output in both modes throws ReviewParseError`; `a 429 from the model propagates and is retryable`; `nothing in reviewer.ts mentions 'AI Review failed'`.
- [ ] **Step 2:** Run; expect failures. Implement.
- [ ] **Step 3: Commit** `fix: a failed model call is an error, never a saved review`

### Task 5: durable queue with pg-boss

**Files:**
- Create: `backend/src/queue/reviewQueue.ts`, `backend/src/queue/reviewQueue.test.ts`, `backend/src/queue/worker.ts`, `backend/src/queue/worker.test.ts`, `backend/src/queue/pgboss.test.ts`, `backend/src/testing/fakeBoss.ts`
- Modify: `backend/src/webhook.ts`, `backend/src/webhook.test.ts`, `backend/src/config.ts`, `backend/src/index.ts`, `backend/package.json` (add `pg-boss`)

**Interfaces:**
- Produces: `QUEUE_NAME = 'review'`; `createBoss(config, logger) -> PgBoss` with `schedule: false`, `superviseIntervalSeconds: 900`, `monitorIntervalSeconds: 900`, `queueCacheIntervalSeconds: 900`, errors logged through `logger`. `ensureQueue(boss, config)` creates the queue with `retryLimit`, `retryDelay`, `retryBackoff: true`, `expireInSeconds: 600`.
- Produces: `createReviewQueue({ store, boss, config, logger, now }) -> { enqueue(input: RunInput) -> Promise<{ outcome, runId }>, attach(workerId: string), wakeAfter(ms: number) }`. `enqueue` calls `store.admitRun` with `enqueue = (run, db) => boss.send(QUEUE_NAME, { runId: run.id }, db ? { db } : {})` and, on `queued`, calls `boss.notifyWorker(workerId)` after the commit.
- Produces: `createReviewWorker({ store, github, reviewer, mailer, queue, config, logger }) -> (jobs: Job<{ runId }>[]) => Promise<void>`. Per job, with a child logger `{ runId, deliveryId, repo, pr }`:
  - `startRun` returns `null` → log and return (already finished).
  - empty diff → `skipRun(id, 'empty_diff')`.
  - success → post to GitHub, `completeRun`, then alert email as today.
  - error with `isRetryable(error)` and `job.retryCount < retryLimit` → `requeueRun(id, message)`, `queue.wakeAfter(retryDelay * 2 ** retryCount * 1000 + 1000)`, rethrow so pg-boss schedules the retry.
  - any other error → `failRun(id, message)` and return normally (pg-boss completes the job; the run carries the failure).
- Produces: `createWebhookHandler({ config, queue, logger })`: after signature and event checks, a missing `X-GitHub-Delivery` → `400 {error:'missing_delivery_id'}`; otherwise `202 { status: outcome, runId }`. `enqueue` throwing → `500 {error:'internal_error'}` so GitHub can redeliver.
- Consumes: `admitRun` and run transitions (Task 3), `isRetryable` (Task 4), `logger` (Task 2).
- `index.ts`: start pg-boss, `ensureQueue`, `boss.work(QUEUE_NAME, { localConcurrency: config.reviewConcurrency, pollingIntervalSeconds: config.queuePollIntervalSeconds }, worker)`, `queue.attach(workerId)`, then `listen`. `SIGTERM`/`SIGINT`: stop accepting HTTP, `boss.stop({ graceful: true })`, `prisma.$disconnect()`.

- [ ] **Step 1: Write failing webhook tests** (fake queue): `signed pull_request -> 202 with outcome and runId`; `missing delivery id -> 400`; `queue throws -> 500`; `ignored events never touch the queue`; existing signature/415 tests keep passing.
- [ ] **Step 2: Write failing worker tests** (fake store, fake github/reviewer/mailer): `success -> one post, run done, review saved`; `429 then success over two jobs -> run done with attempts 2, posted once`; `ReviewParseError -> run failed, nothing posted, no review`; `retryable error on the last retry -> run failed`; `empty diff -> skipped, model not called`; `startRun null -> nothing happens`; `alert email still sent for critical issues`.
- [ ] **Step 3: Write failing queue tests** (fake boss): `queued -> boss.send with runId and notifyWorker after`; `duplicate and skipped -> no send, no notify`; `wakeAfter calls notifyWorker after the delay` (fake timers via `node:test` `mock.timers`).
- [ ] **Step 4: Write failing Postgres pg-boss tests** (when `TEST_DATABASE_URL` is set): `enqueue commits the run and the job together` (`boss.getJobById` finds it); `a failing send rolls back the run`; `a worker claims the job and the run ends done` (real boss, fake github/reviewer).
- [ ] **Step 5:** Run; expect failures. Implement. Remove `createReviewProcessor` and its background `.catch`.
- [ ] **Step 6:** All tests pass with and without `TEST_DATABASE_URL`.
- [ ] **Step 7: Commit** `feat: durable review queue on postgres with pg-boss`

### Task 6: cache denials for repos without an installation

**Files:**
- Modify: `backend/src/auth/repoAccess.ts`, `backend/src/auth/repoAccess.test.ts`

- [ ] **Step 1: Write failing test:** `installationIdFor null -> denial cached; a second call inside the ttl asks github nothing`.
- [ ] **Step 2:** `check()` saves `canRead = false` when `installationIdFor` returns `null`. A thrown error is still not cached.
- [ ] **Step 3: Commit** `fix: cache repo access denials for repos without an installation`

### Task 7: docker and compose

**Files:**
- Create: `backend/.dockerignore`, `frontend/.dockerignore`, `backend/docker-entrypoint.sh`
- Modify: `backend/Dockerfile`, `frontend/Dockerfile`, `frontend/next.config.ts` (`output: 'standalone'`), `docker-compose.yml`, `.env.example`

**Interfaces:**
- Backend image: stage `deps` (`npm ci`), stage `build` (`prisma generate`, `npm run build`), stage `runtime` (`npm ci --omit=dev`, copies `dist/`, `prisma/`, generated client; `apk add openssl`; `USER node`; `ENTRYPOINT ["./docker-entrypoint.sh"]` runs `prisma migrate deploy` then `exec node dist/index.js`; `HEALTHCHECK` on `/healthz`). `prisma` moves to `dependencies` so `migrate deploy` exists at runtime.
- Frontend image: `ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` in the build stage; runtime copies `.next/standalone`, `.next/static`, `public`; `USER node`; `CMD ["node", "server.js"]`.
- Compose: `postgres` with a `pg_isready` healthcheck; `backend` waits for `service_healthy`, has its own healthcheck; `frontend` gets the publishable key as a build arg and waits for a healthy backend. All values come from a root `.env` copied from `.env.example`.

- [ ] **Step 1:** Write the files. `docker build` both images; `docker run --rm <backend> id -u` prints a non-zero uid.
- [ ] **Step 2:** From a fresh clone of the branch in a scratch directory: `cp .env.example .env`, fill real keys, `docker compose up --build`. Backend logs show migrations applied and pg-boss started; `curl localhost:3001/healthz` is 200; `localhost:3000` serves the landing page. Send a signed test webhook to the compose backend and see the run reach a final state. Kill the backend mid-run once and see the job retried after restart.
- [ ] **Step 3: Commit** `chore: multi-stage non-root docker images and a compose setup that works from a clone`

### Task 8: CI and docs

**Files:**
- Create: `docs/design.md`
- Modify: `.github/workflows/ci.yml`, `docs/migrations.md`, `.env.example`

- [ ] **Step 1:** CI backend job: `npm ci`, `npx prisma generate`, migrate + drift check, `npm run typecheck`, `npm test` (with `TEST_DATABASE_URL`, so pg-boss and concurrency tests run), `npm run build`. Add a job that runs `docker build` for both images (no push).
- [ ] **Step 2:** `docs/design.md`: request flow diagram (text), why pg-boss on the same Postgres instead of Redis, the admission transaction (lock, idempotency, cap), retry policy, statuses, the Neon polling trade-off, and known limits: the rate limiter and identity cache are in memory (fine for one instance, not for several); a retry after a partial GitHub post can repeat the summary comment (phase 3 replaces it with one edited comment and a check run).
- [ ] **Step 3:** `docs/migrations.md`: `2_review_runs` deletes legacy failed reviews; pg-boss creates its `pgboss` schema on first start (needs `CREATE` on the database, which Neon's owner role has).
- [ ] **Step 4: Commit** `ci: typecheck, build and docker images in ci; document the queue design`
