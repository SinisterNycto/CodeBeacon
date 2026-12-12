# Backend design notes

How a pull request becomes a review, and why it is built this way.

## Request flow

```
GitHub ──POST /api/webhook──▶ Express
                               │ 1. verify HMAC signature (raw body)
                               │ 2. which events start a review:
                               │      pull_request opened / synchronize / ready_for_review (not drafts) → push run
                               │      issue_comment "@codebeacon-by-swastik review" by an owner, member or collaborator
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

If the process dies on every attempt, pg-boss gives up on the job but nothing
in the worker gets to run, so the run stays `running`. The next admission for
that installation marks a run `failed` (`abandoned`) once an hour has passed
since its last start, which is longer than all the retries together. It happens
there, not on a timer, so an idle database can still sleep. Until a delivery
arrives the dashboard shows the run as running, and its check run on GitHub
stays in progress.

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
and drafts are skipped too. An `@codebeacon-by-swastik review` comment always asks for a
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
(recorded for every call, see "Feedback and cost"). Two providers implement it, picked by `MODEL_PROVIDER`:
`model/gemini.ts` on `@google/genai`, and `model/groq.ts`, a plain `fetch` to
Groq's OpenAI-compatible endpoint with strict JSON schema output. Errors keep
the HTTP `status`, which is what `isRetryable` reads. Groq refuses output that
breaks the schema with `json_validate_failed`; that becomes a
`ReviewParseError`, the same as unreadable JSON, so the file is asked once
more and then listed as not reviewed instead of failing the whole run.

The primary model (`REVIEW_MODEL`) falls back to `REVIEW_FALLBACK_MODEL` when
the provider says the model doesn't exist (404) or is overloaded (503, which
the first real run hit repeatedly on Gemini). The fallback can run on the
other provider (`REVIEW_FALLBACK_PROVIDER`, which defaults to the other one
when both keys are set). Then a used-up quota (429) and a request too large
for Groq's 8K tokens a minute (413) fall back too, because the other key has
its own limits: the two free tiers cover for each other. With one provider, a
429 goes back to the queue, and so does any error from the fallback. Requests
use temperature 0, so the same change gets the same review.

The two providers' models differ, so a review served by the fallback can read
differently from one served by the primary. The eval never falls back: its
numbers belong to the one model named.

The system prompt is one of three named prompts in `review/prompts.ts`
(`REVIEW_PROMPT`). They differ in what they ask for; all of them keep the line
number rule, the earlier-findings rule, the repo's rules and the injection
guard.

## Evaluation

`npm run eval` measures a model and prompt on 50 real bug fixes from
BugsInPy (Python) and BugsJS (JavaScript). Each fix is reversed into a pull
request that puts the bug back; the lines the fix touched are the answer key.
The cases, how they were picked and their licenses are in
`backend/eval/README.md`; the results are in the README.

- **Same code path as production.** The runner calls `reviewFiles`, the
  function the worker uses, with the buggy file as the head version. Only the
  repo settings are fixed (no rules, every severity kept, no earlier findings)
  and the fallback model is off, so a number belongs to the model named.
- **Scoring.** A finding hits when it is in a file the fix changed, within 3
  lines of a ground-truth line; a case is caught when any finding hits.
  Precision is a lower bound, because a finding that misses the planted bug
  can still be a real problem.
- **Clean-fix control.** On small diffs, a reviewer that flags every changed
  line would score near-perfect recall. `--control` also reviews each case's
  original fix as a PR; a finding on the lines the fix wrote is a false alarm.
  Net recall (bug caught, fix left alone) is what models are ranked by. The
  first 120b run made the need plain: 98% recall and 99% precision on the
  buggy side alone.
- **Cache.** Every answer is saved under `backend/eval/cache/`, keyed by a
  hash of the request (model, prompts, schema, temperature) and how many times
  the run has asked it. An answer the provider rejects as unreadable is the
  model's answer too, so it is recorded and fails the same way on replay.
  Reruns are free, a run stopped by a daily limit picks up where it left off,
  and the repository holds the answers behind every number in the README.
- **Smoke eval in CI.** CI replays five cases from the cache with no key and
  no network and compares the result with `eval/results/smoke.json`. A change
  to the default prompt or to what the engine sends changes the requests, so
  the replay misses and CI says to record a fresh run. The smoke set doesn't
  cover the other two prompts.
- **Limits.** These projects are famous, so a model may have seen the fixes
  in training. One run per pair at temperature 0, so a difference of a case or
  two is noise. A reverted fix can read like an odd change, which may make
  some bugs easier to spot. Python and JavaScript only, small fixes only.

- **What it found (50 cases a row).** Net recall: `gpt-oss-120b` focused 52%,
  `gpt-oss-20b` 52%, `gemini-3.5-flash-lite` focused 48%, `gpt-oss-120b`
  checklist 40% and default 20%. 120b focused beats 20b at the same net recall
  because it finds more bugs (90% against 74%) and had no unreadable files
  (20b had 9). An earlier `gemini-2.5-flash` scored 68%, but since 2026-12-01
  that id is served by `gemini-3.5-flash-lite`. Recommended on free tiers:
  Groq with the `focused` prompt and `gemini-3.5-flash-lite` as the fallback,
  which flags fewer correct fixes than 120b (16% against 46%) and misses more
  bugs (58% recall against 90%).
  The code defaults are unchanged; the choice is made in the environment.

## Checking findings a second time

The weak side of the first pass is false alarms, not misses: `gpt-oss-120b`
with `focused` caught 45 of 50 bugs and also flagged 23 of the 50 correct
fixes. So a second step takes each finding and asks the model to confirm or
reject it. Two versions were measured on the same 50 cases, with the rule for
keeping one fixed before measuring (`docs/plans/phase-5-agentic-context.md`).

| | Bugs caught | Correct fixes flagged | Net recall | Tokens |
| --- | --- | --- | --- | --- |
| First pass only | 45 | 23 | 26 | 309k |
| One check per finding | 40 | 15 | 31 | 467k |
| Check with repository tools | 35 | 10 | 30 | 1050k |

- **With tools** the check could read files, search the code and find
  references, for up to 4 turns. It did not beat the single call, so it is not
  part of the product. The code stays for the eval (`--verify tools`).
- **The single call** ships as `REVIEW_VERIFY=single`, off by default. It is
  one extra request per finding, after the severity and repeat filters.
- **It fails open.** Only an explicit rejection drops a finding. Unreadable
  output, a rate limit or any other error keeps it, and never retries the
  whole review. The summary comment counts what was dropped.
- **Some verdicts contradict their own reason.** In the run with tools, some
  rejections explain why the claim is true, which suggests the model read
  "reject" as rejecting the change. This happened on buggy and correct code
  alike; flipping those verdicts by hand gives 28, so the outcome holds. The
  wording was not changed and re-measured: the prompt had already had its one
  revision, and tuning further on the benchmark would flatter the number.
- **Unreadable answers.** gpt-oss left a required field out of lookup
  requests, or wrote its answer at the end of its reasoning, and Groq's strict
  schema check rejected both (39 of 101 calls in a first attempt). The run
  with tools therefore sends no response format and validates the answer
  itself; the single call kept the strict request and had no such failures.

## Feedback and cost

Two questions the review logs can't answer alone: were the comments wanted,
and what did the reviews cost.

**Why feedback is pulled.** GitHub sends no webhook when someone reacts to a
review comment, and REST does not say whether a review thread is resolved. One
GraphQL query returns both. A scheduled poll would work too, but it would keep
the Neon database awake (see "The database is allowed to sleep"), so the sync
runs only when we already hear about the PR.

**When a sync runs.** Each sync is a job on the review queue:

- the PR is closed;
- a review thread is resolved or unresolved (`pull_request_review_thread`,
  see the README);
- before a review of the same PR. This one is best effort: a failed sync is
  logged and the review goes on.

A PR we never reported a finding on is skipped without calling GitHub. In a
close or thread sync, a transient error (429, 5xx) is retried through the
queue, and any other error is logged and ends the sync.

**What is stored.** Each inline comment we post carries a hidden marker,
`<!-- codebeacon:finding -->`. A sync reads every review thread, takes its
first comment when a bot wrote it and it carries the marker, and replaces that
PR's `BotComment` rows with the result. The unit is the GitHub comment, not
the saved finding, so nothing has to be matched back to `Issue` rows, and a
deleted comment stops counting. A GraphQL error throws before anything is
saved, so a partial answer never replaces stored rows.

**Acceptance.** Per comment, as `feedback/rate.ts` computes it:

- accepted: more thumbs-up than thumbs-down, or resolved with no reaction
  either way;
- rejected: more thumbs-down than thumbs-up;
- no signal: everything else, such as an open thread with no reactions or
  equal counts of each.

Rate = accepted / (accepted + rejected), null when neither has happened. The
parts come back with the rate, because "resolved" can also mean dismissed.

**Calls and tokens.** `model/meter.ts` wraps the review provider and the
verifier. Each call's record (provider, model, purpose, tokens, latency,
outcome, cost) goes to a list for the current run, held in
`AsyncLocalStorage`. That keeps concurrent runs apart without passing a
collector through the reviewer, verifier and engine. The worker saves the list
in a `finally`, so the calls of a review that fails are kept. A save failure
is logged, not thrown. A retried run keeps the calls of every attempt.

Cost is an estimate at list price, not a bill. `model/pricing.ts` holds USD
per million input and output tokens, each with the date it took effect; a call
is priced with the price in effect when it ran (UTC). Prices were read from the
vendors' pages on 2026-12-07. An unknown model or missing token counts give no
cost (null), never zero.

**Endpoints.** `GET /api/insights?repo=owner/name` returns `{ feedback }`: the
feedback counts and acceptance rate. Without `repo` it covers every repository
the user can read. A `repo` the user can't read gets 404, as `GET /api/reviews`
does.

Cost and token counts are not served. The person reading the dashboard does not
pay for the model calls, and anyone signed in can read a public repository's
reviews, so a review only says which models ran and how long it took. The
operator reads cost from the `ModelCall` table.

The dashboard also uses `GET /api/repos`, `GET /api/pulls?repo=`,
`GET /api/reviews/:id`, `GET /api/reviews/:id/diff` and
`GET /api/config?repo=`. The diff is fetched from GitHub on each view; no source
code is stored. A run's stored error text is never returned, only a reason from
a fixed list.

## Context size per call

The engine sends each file's head version as context: the whole file under
400 lines, windows of 25 lines around each hunk otherwise. The cap per call
depends on the provider (`REVIEW_CONTEXT_CHARS` overrides it): 60 000
characters on Gemini, 16 000 on Groq, whose free tier allows 8K tokens a
minute and rejects a bigger single request with a 413 that no retry fixes.
A short file that would go over the cap falls back to windows instead of
being cut off at the cap, which could drop the change itself.

## Known limits

- **One instance.** The per-user rate limiter and the Clerk identity cache
  live in process memory. That is correct for the single instance this runs
  on. With several instances each would keep its own counts, and the limiter
  would need a shared store (Postgres or Redis). The queue itself is already
  safe to run on several instances.
- **A sleeping host loses webhooks.** GitHub gives up after 10 seconds and
  does not redeliver. A free host that stops idle services takes longer than
  that to wake, so the delivery that wakes it is lost unless someone
  redelivers it or asks again with `@codebeacon-by-swastik review`.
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
- **Reactions added after the last sync are missed.** Syncs run only on the
  triggers above, so a reaction added since then counts from the next sync.
- **Comments from before this feature are not counted.** They have no marker,
  so they have no feedback and are not in insights.
- **Anyone who can react is counted.** On a public repo that means anyone with
  a GitHub account.
- **A bot that copies the marker is counted.** The check is the marker and a
  bot author, so any bot that writes the marker is taken as ours.
- **A late sync can overwrite a newer one.** Saves for one PR take turns, but
  nothing checks which sync read GitHub later, so an older sync that finishes
  last keeps its rows.
- **A killed process loses its calls.** Calls wait in memory until the review's
  model work ends, so a process killed mid-review loses the calls it made.
- **Failed calls have no token counts.** A call that throws records none, so
  any tokens the vendor billed for it are missing from the totals.
- **Cost ignores caching and batch discounts.** It is the list price of the
  tokens sent and received.
