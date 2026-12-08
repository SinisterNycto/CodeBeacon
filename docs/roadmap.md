# CodeBeacon revamp roadmap

Goal: turn CodeBeacon from "a webhook that pastes a diff into Gemini" into a
GitHub code reviewer you can defend in an interview: secure, reliable, measured,
and honest about what it does.

Each phase ships on the `revamp` branch with small, lower-case commits, and each
one leaves the app working. Phases are ordered so later work rests on earlier
work: you can't measure review quality (phase 4) before reviews run reliably
(phase 2), and the frontend (phase 7) waits until the data it shows exists.

## Phase 1: security and identity

Plan: `docs/plans/phase-1-security.md`

Problems today:
- Users type in any GitHub username and see that person's reviews and alerts.
- The Express API has no auth and sends `Access-Control-Allow-Origin: *`.
- A PR can tell the model to approve it, and the bot posts a real `APPROVE`.
- Model output is posted to GitHub as-is (`@mentions` ping real people).
- No limit on how many reviews one installation can trigger on our Gemini key.
- Schema changes are raw `ALTER TABLE` at boot instead of migrations.

Done when:
- Identity comes from a GitHub account linked in Clerk (OAuth-verified), stored by numeric GitHub id.
- The backend verifies the Clerk session token itself; it never trusts a user id from the caller.
- A user sees a review only if GitHub says they can read that repository.
- The bot only ever posts `COMMENT` reviews; the diff is wrapped as untrusted data; mentions are neutralised.
- Per-installation daily review cap and per-user API rate limit.
- Prisma migrations replace `ensureSchema()`; CI runs backend tests.

## Phase 2: foundation

- Backend to TypeScript (it's ~600 lines; convert before it grows).
- Durable job queue on the existing Postgres (pg-boss): the webhook enqueues, a worker reviews.
- Idempotency on `X-GitHub-Delivery`; review status `queued / running / failed / done`; retries with backoff on 429 and 5xx; failures are never saved as reviews.
- Structured logging (pino) with a request/delivery id.
- Docker: `.dockerignore`, multi-stage, non-root, `prisma migrate deploy` on start; `docker compose up` works from a fresh clone.

## Phase 3: review engine

- Skip lockfiles, generated and vendored files; review file by file and merge results.
- Send full file content around each hunk, not just the hunk.
- Incremental reviews on `synchronize`: only the new commits (compare API), one summary comment that is edited instead of reposted, no repeated findings.
- Skip drafts; `@codebeacon review` comment trigger; per-repo `.codebeacon.yml` (ignore paths, rules, severity threshold).
- Publish results as a GitHub Check Run with annotations.
- Move to `@google/genai` behind a small model-provider interface.

## Phase 4: evaluation harness

- Build a benchmark from real bug-fix commits: revert the fix to get a buggy PR; the lines the fix touched are ground truth.
- `npm run eval` reports recall, precision and false positives per model and prompt.
- Results table in the README; a small smoke eval in CI.

## Phase 5: agentic context

- Give the model bounded tools (`read_file`, `search_code`, `find_references`) in a loop with a token budget.
- Keep it only if the phase 4 numbers improve. Only then call it an agent.
- Result: the tools did not earn their place (net recall 30/50, against 31/50 for a single confirming call and 26/50 for no check). The single call ships as `REVIEW_VERIFY=single`, off by default; the project is not described as an agent. Details in `docs/design.md`.

## Phase 6: feedback and cost

- Track 👍/👎 reactions and resolved threads on bot comments; show an acceptance rate.
- Record tokens, latency, model and cost per review.
- Result: the acceptance rate and model cost are returned by the API (`GET /api/insights`, and `usage` on each review in `GET /api/reviews`); the charts are phase 7.

## Phase 7: frontend revamp

- Repo-centric dashboard (repos you can access, their PRs, run status), review detail with the diff, acceptance and cost charts, settings for alerts and repo config.
- Honest landing page copy. Frontend lint joins CI here.

## Phase 8: ship

- README rewrite: architecture diagram, demo GIF, live link, eval results, a "design decisions and trade-offs" section.
- Result: the README is rewritten and the deploy steps are in `docs/deploy.md`. The demo GIF shows review comments and the summary on a real pull request. Deployed on 2026-12-08: a push review, the email alert and reaction syncing were checked on the live setup.
