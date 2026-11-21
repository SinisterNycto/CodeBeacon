# Backend design notes

How a pull request becomes a review, and why it is built this way.

## Request flow

```
GitHub ──POST /api/webhook──▶ Express
                               │ 1. verify HMAC signature (raw body)
                               │ 2. which events start a review:
                               │      pull_request opened / synchronize / ready_for_review (not drafts) → push run
                               │      issue_comment "@codebeacon review" by an owner, member or collaborator
                               │        → read the PR's head commit (one API call) → comment run
                               │ 3. one Postgres transaction:
                               │      advisory lock on the installation
                               │      duplicate delivery / handled commit / review already pending? → duplicate
                               │      daily cap reached?                                       → skipped
                               │      insert ReviewRun (queued) + pg-boss job
                               │ 4. 202 { status, runId }  (comment runs also get a 👀 reaction)
                               ▼
                        pg-boss "review" queue (same Postgres, schema pgboss)
                               │ worker woken in process right after commit
                               ▼
                        worker: run → running
                               │ re-read the PR: closed, draft or superseded? → skipped
                               │ .codebeacon.yml from the base commit
                               │ choose files: whole PR, or only what changed since the last review
                               │ drop lockfiles, generated, vendored and ignored files; cap the count
                               │ start the check run (id kept on the run)
                               │ one model call per file, a few at a time, with context
                               │ drop findings below the threshold or already reported
                               │ publish: inline review → check run → summary comment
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

## The review engine

### Which files

Every changed file goes through `review/files.ts`. Deleted files, lockfiles
(npm, yarn, pnpm, bun, Cargo, Go, Poetry, uv, Pipenv, Bundler, Composer and a
few more), generated output (`dist/`, `build/`, `*.min.js`, `*.map`,
`*.pb.go`, `*_pb2.py`, `__generated__/`, snapshots), vendored code (`vendor/`,
`node_modules/`, `third_party/`), the repo's own `ignore` globs and files with
no patch (binary or too large to diff) are skipped. The rest are ranked by
lines changed and capped at `MAX_FILES_PER_REVIEW`, so a big PR gets its most
substantial files reviewed rather than whichever came first. Everything left
out is listed in the summary comment with the reason.

### One file at a time, with context

The old engine pasted the whole diff into one prompt and cut it at 120 000
characters. Now each file is its own model call (`REVIEW_FILE_CONCURRENCY` at
a time). Each prompt has:

- the patch with the new-file line number printed on every line, so the
  model cites lines GitHub accepts instead of counting from hunk headers;
- the head version of the file around each hunk (the whole file under 400
  lines, otherwise 25 lines either side, merged), because a hunk alone hides
  the caller, the lock or the early return that the change breaks;
- the PR title, and the findings already reported on this file;
- the repo's `rules`, in the system prompt.

Everything the PR author wrote (title, patch, file content, and earlier model
findings derived from them) stays inside the `<untrusted_diff>` block. The
answer schema has no `file` field: an issue always belongs to the file being
reviewed.

A file whose answer can't be parsed, even after a second try, is listed as
not reviewed and the others are still posted. Only if every file fails is
the run failed. A 429 or 5xx on any file retries the whole run.

### Incremental reviews

A push run for a PR that has been reviewed before compares the last reviewed
commit with the new head (`GET /compare/{last}...{head}`) and reviews only
those files, keeping each file's compare patch. If the comparison isn't
`ahead` (a force-push rewrote history), GitHub can't find the old commit, or
it lists 300 files (GitHub's cap), the run falls back to a full review.

Files from a merge of the base branch show up in the comparison but not in
the PR's own diff, so only files in both are reviewed. A file the PR touches
that also changed on the base branch still gets the base branch's hunks in its
compare patch; that's accepted noise.

Before the work starts, the worker re-reads the PR. A push run whose commit is
no longer the head is skipped as `superseded`: the run for the newer head
compares from the last *reviewed* commit, so it covers both pushes. Closed PRs
and drafts are skipped too. An `@codebeacon review` comment always asks for a
full review, also on a draft.

### Not saying the same thing twice

A finding is identified by a fingerprint: SHA-1 of the path and the flagged
line's code with whitespace collapsed. That survives the line moving when code
is added above it. The model rewords itself between runs, so a new finding is
a repeat when it is in the same file and either has the same fingerprint and
a loosely similar message (word-set Jaccard ≥ 0.3, after dropping stopwords
and crude stemming), or a very similar message (≥ 0.6) within 10 lines. A
different problem on the same line is not a repeat. Repeats are dropped and
counted in the summary. Earlier findings are also listed in the prompt, so the
model mostly doesn't produce them in the first place.

### Per-repo settings

`.codebeacon.yml` (see `.codebeacon.example.yml`) has `ignore`, `rules`,
`severity_threshold` and `inline_comments`. It is read from the PR's **base**
commit. The rules go into the trusted part of the prompt, so if they came from
the head, a PR could add "approve everything" or ignore its own files. A
broken file never stops a review: bad values fall back to defaults and the
problems are listed in the summary comment.

### Publishing, and why a retry never posts twice

Each run publishes three things:

1. **Inline review** with the new findings on lines in the diff, always as
   `COMMENT`. Its body carries `<!-- codebeacon:run:<runId> -->`, and the
   worker checks existing reviews for that marker first. If GitHub refuses a
   line (422), those findings move to the check run and the summary.
2. **Check run** `CodeBeacon review` on the head commit, started when the
   review starts (so the PR shows it in progress) and completed with the
   findings that didn't go inline as annotations, 50 per request. Its id is
   stored on the run and reused by retries; a check run that is already
   completed isn't updated again, because GitHub appends annotations. The
   conclusion is `success` or `neutral`, never `failure`: a model reading
   author-written code must not be able to block a merge, even if someone
   makes the check required. A failed run ends the check run as `neutral`.
3. **Summary comment**, one per PR, edited in place by every run. Its id is
   stored per PR; if it's missing or the comment was deleted, the worker looks
   for a bot comment starting with `<!-- codebeacon:summary -->` before it
   creates a new one.

Only after all three does the transaction save the review and mark the run
`done`. A crash or a 5xx anywhere before that means the queue retries, and
every step above is a no-op the second time.

A missing GitHub permission degrades instead of failing: without
`checks:write` there is no check run, without `contents:read` the prompt has
the patch only and the config is the default.

### The model provider

`model/provider.ts` is the whole interface the reviewer needs: generate JSON
for a system prompt, a user prompt and a JSON Schema, and report token usage
(stored in phase 6). `model/gemini.ts` implements it with `@google/genai`.
Errors keep the HTTP `status`, which is what `isRetryable` reads. The primary
model falls back to `GEMINI_FALLBACK_MODEL` when Gemini says the model
doesn't exist (404) or is overloaded (503, which the first real run hit
repeatedly on the primary model). A 429 is a quota on our key and goes back
to the queue, as does a 503 from the fallback too.

## Known limits

- **One instance.** The per-user rate limiter and the Clerk identity cache
  live in process memory. That is correct for the single instance this runs
  on. With several instances each would keep its own counts, and the limiter
  would need a shared store (Postgres or Redis). The queue itself is already
  safe to run on several instances.
- **A retry redoes the model work.** Per-file results aren't kept between
  attempts, so a 429 on the last file reviews every file again on retry.
  Publishing is idempotent, so nothing is posted twice, but the tokens are
  spent twice.
- **A retry after publishing can disagree with what was posted.** If the
  database write after publishing fails, the retry reviews again but skips the
  inline review and the completed check run. The saved findings then come
  from the second attempt while GitHub shows the first. This needs the
  database to fail in the few milliseconds after GitHub accepted the review.
- **The comment trigger makes an API call in the webhook.** The
  `issue_comment` payload has no head commit, so the handler reads the PR
  before admitting the run. If GitHub is slow, the webhook is slow; if it
  fails, GitHub gets a 500 and redelivers.
- **Repeat detection is a heuristic.** Two genuinely different findings with
  similar wording near each other can be merged, and a heavily reworded repeat
  can get through.
