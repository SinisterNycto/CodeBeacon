# Backend design notes

How a pull request becomes a review, and why it is built this way.

## Request flow

```
GitHub ──POST /api/webhook──▶ Express
                               │ 1. verify HMAC signature (raw body)
                               │ 2. ignore everything but pull_request opened/synchronize
                               │ 3. one Postgres transaction:
                               │      advisory lock on the installation
                               │      duplicate delivery / handled commit? → duplicate
                               │      daily cap reached?                   → skipped
                               │      insert ReviewRun (queued) + pg-boss job
                               │ 4. 202 { status, runId }
                               ▼
                        pg-boss "review" queue (same Postgres, schema pgboss)
                               │ worker woken in process right after commit
                               ▼
                        worker: run → running
                               │ fetch PR files (installation token)
                               │ ask the model
                               │ post one COMMENT review to GitHub
                               │ one transaction: save Review + run → done
                               ▼
                        alert email to the PR author, if they opted in
```

## Why a queue, and why pg-boss

GitHub gives a webhook 10 seconds and then marks the delivery failed. A review
takes longer than that, so the old code answered first and reviewed in a
floating promise. A crash or deploy lost the review silently, and nothing
recorded that it ever existed.

Now the delivery is written down before GitHub gets its answer. pg-boss keeps
jobs in Postgres, which the app already depends on, so there is no Redis to
run, pay for, or keep consistent with the database. The run row and the job
are inserted in the same transaction (pg-boss accepts the Prisma transaction
as its `db`), so there is never a run without a job or a job without a run.
If that transaction fails GitHub gets a 500 and can redeliver.

## Admission: idempotency and the daily cap

`store.admitRun` takes `pg_advisory_xact_lock(1, installationId)` first, so
two deliveries for the same installation are admitted one at a time. Under
READ COMMITTED each statement after the lock sees what the previous holder
committed, which makes the checks below race-free:

- same `X-GitHub-Delivery` id seen before → `duplicate` (GitHub retries and
  manual redeliveries reuse the id);
- a run for the same repo, PR and commit that is `queued`, `running` or
  `done` → `duplicate` (`opened` and `synchronize` can both fire for one
  commit);
- runs for the installation queued in the last 24 hours (not counting
  `skipped`) at `MAX_REVIEWS_PER_INSTALLATION_PER_DAY` → `skipped` with
  `error = 'daily_limit'`. Counting runs at admission, not reviews after
  saving, means a burst of webhooks can't overshoot the cap.

A commit whose run `failed` or was `skipped` is re-queued by the next delivery
for it, reusing the same row.

The Postgres contract tests run ten concurrent admissions against a cap of two
and check that exactly two are queued.

## Run statuses

| status    | meaning                                                         |
|-----------|-----------------------------------------------------------------|
| `queued`  | admitted, waiting for the worker (also between retries)          |
| `running` | a worker has it; `attempts` counts how many times this happened  |
| `done`    | review posted and saved; `reviewId` points at it                  |
| `failed`  | gave up; `error` says why; nothing was posted or saved            |
| `skipped` | over the daily cap, or the PR had no diff; `error` says which    |

A `Review` row exists only for a `done` run. Earlier versions saved and posted
a placeholder ("AI Review failed...") when the model call failed; migration
`2_review_runs` deletes those.

## Retries

The model client and Octokit both report HTTP status. `isRetryable` treats 429,
5xx and network errors as transient. The worker then puts the run back to
`queued` and rethrows, and pg-boss retries the job with exponential backoff
(`QUEUE_RETRY_DELAY_SECONDS * 2^n`, up to `QUEUE_RETRY_LIMIT` retries). Any
other error, such as model output that isn't JSON even after a plain-text retry
or a 404 from GitHub, fails the run at once: retrying would fail the same way.

A job that stays active for 10 minutes (the process died mid-review) expires
and pg-boss retries it. `startRun` accepts a run that is still `running` for
exactly this case.

## The database is allowed to sleep

Production runs on Neon's free tier, which suspends the database after a few
minutes without queries and bills for every minute it is awake. A queue that
polls every two seconds would keep it awake around the clock. So:

- after committing a job the webhook wakes the worker in process
  (`boss.notifyWorker`), so new reviews start immediately;
- after a transient failure a timer wakes the worker when the retry is due;
- polling (`QUEUE_POLL_INTERVAL_SECONDS`, default 600) is only a backstop
  for jobs left over from a restart;
- pg-boss's housekeeping runs every 15 minutes, not every minute;
- LISTEN/NOTIFY is off. It needs a pinned connection, which doesn't work
  through Neon's pooler and would keep the database awake anyway.

The cost is that a job left over from a restart can wait up to 10 minutes.

## Logging

pino writes JSON to stdout. Every request gets an id: the
`X-GitHub-Delivery` header for webhooks (so a log line can be matched to the
delivery in the GitHub App settings), a valid incoming `X-Request-Id`, or a
fresh UUID. It is echoed as the `x-request-id` response header. Worker logs
carry `runId` and `deliveryId`. Authorization, cookie and signature headers
are redacted.

## Known limits

- **One instance.** The per-user rate limiter and the Clerk identity cache
  live in process memory. That is correct for the single instance this runs
  on. With several instances each would keep its own counts, and the limiter
  would need a shared store (Postgres or Redis). The queue itself is already
  safe to run on several instances.
- **Repeated summary after a partial post.** Posting is two GitHub calls (a
  summary comment, then the inline review). If the second one fails with a
  5xx, the retry posts the summary again. Phase 3 replaces this with one
  summary comment that is edited in place and a check run.
- **Posted but not saved.** If GitHub accepts the review and the database
  write after it fails, the retry posts again. This needs the database to fail
  between two statements a few milliseconds apart; phase 3's edited summary
  makes a repeat harmless.
