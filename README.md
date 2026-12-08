# CodeBeacon

A GitHub App that reviews pull requests with a language model. It comments on the lines it has doubts about, keeps one summary up to date as you push, and shows every review on a dashboard.

**Live:** [code-beacon.vercel.app](https://code-beacon.vercel.app)

Its accuracy is measured rather than assumed: a [benchmark of 50 real bugs](#how-well-it-works) reports both what it catches and what it gets wrong.

![CodeBeacon commenting on a pull request, then updating its summary](docs/assets/demo.gif)

## What it does

- Reviews a pull request when it is opened, pushed to or marked ready. Drafts are left alone.
- Reads one file at a time, with the surrounding code, and skips lockfiles, generated and vendored files.
- Posts inline comments, a check run and a single summary comment that it edits instead of reposting.
- After a push, reviews only what changed since the last review and does not repeat what it already said.
- Runs a full review on demand: comment `@codebeacon-by-swastik review` (repository owners, members and collaborators).
- Takes per-repository settings from [`.codebeacon.yml`](.codebeacon.example.yml): ignored paths, extra rules, a severity threshold.
- Turns 👍, 👎 and resolved threads on its comments into an acceptance rate.
- Shows the repositories you can read, their pull requests, the status of each run and every review next to its diff.
- Optionally emails a pull request's author about critical findings.

It only ever comments. It never approves, requests changes or fails a check, so it cannot block or unblock a merge.

## Architecture

```mermaid
flowchart LR
    GH[GitHub]
    subgraph backend [Backend: Express + TypeScript]
        WH[Webhook handler]
        W[Review worker]
        API[Dashboard API]
    end
    DB[(Postgres<br/>data + job queue)]
    LLM[Groq / Gemini]
    UI[Next.js dashboard]
    Clerk[Clerk<br/>GitHub sign-in]

    GH -- signed webhook --> WH
    WH -- run + job, one transaction --> DB
    DB --> W
    W -- one call per file --> LLM
    W -- inline comments, check run, summary --> GH
    W --> DB
    UI -- session token --> API
    UI --- Clerk
    API --> DB
    API -- may this user read this repo? --> GH
```

The webhook handler only verifies the signature, records the work and answers. The review happens in a worker, so a slow model never times out GitHub, and a crash or deploy does not lose a review that was accepted.

| Layer | Technology |
| --- | --- |
| Backend | Node.js 22, TypeScript, Express, Octokit |
| Queue | [pg-boss](https://github.com/timgit/pg-boss), in the same Postgres |
| Database | PostgreSQL, Prisma migrations |
| Models | Groq (`gpt-oss`) or Google Gemini, each able to cover for the other |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS |
| Sign-in | Clerk with GitHub |
| Tooling | `node:test`, GitHub Actions, Docker Compose |

## How well it works

The benchmark in [`backend/eval`](backend/eval/README.md) takes 50 real bug fixes from open-source Python and JavaScript projects (the BugsInPy and BugsJS datasets) and reverses each into a pull request that puts the bug back. A bug counts as caught when a finding lands within 3 lines of what the fix changed. Each original, correct fix is reviewed too, to count false alarms. It runs the same review code as production.

<!-- eval:start -->
| Model | Prompt | Cases | Recall | Clean fix flagged | Net recall | Precision | FP / case | Recall (warning+) | Clean fix flagged (warning+) | Net recall (warning+) | Unreadable files | Tokens in / out |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gemini-2.5-flash` | default | 50 | 92% (46/50) | 28% (14/50) | 68% (34/50) | 100% (64/64) | 0.0 | 92% (46/50) | 24% (12/50) | 72% (36/50) | 0 | 253.7k / 12.2k |
| `openai/gpt-oss-120b` | focused + verify | 50 | 80% (40/50) | 30% (15/50) | 62% (31/50) | 98% (47/48) | 0.0 | 80% (40/50) | 30% (15/50) | 62% (31/50) | 0 | 335.9k / 131.0k |
| `openai/gpt-oss-120b` | focused + verify with tools | 50 | 70% (35/50) | 20% (10/50) | 60% (30/50) | 100% (42/42) | 0.0 | 70% (35/50) | 20% (10/50) | 60% (30/50) | 0 | 823.4k / 226.3k |
| `openai/gpt-oss-120b` | focused | 50 | 90% (45/50) | 46% (23/50) | 52% (26/50) | 98% (60/61) | 0.0 | 90% (45/50) | 46% (23/50) | 52% (26/50) | 0 | 218.4k / 90.8k |
| `openai/gpt-oss-20b` | default | 50 | 74% (37/50) | 26% (13/50) | 52% (26/50) | 98% (49/50) | 0.0 | 74% (37/50) | 22% (11/50) | 56% (28/50) | 9 | 141.4k / 91.3k |
| `gemini-3.5-flash-lite` | focused | 50 | 58% (29/50) | 16% (8/50) | 48% (24/50) | 97% (32/33) | 0.0 | 58% (29/50) | 16% (8/50) | 48% (24/50) | 0 | 261.0k / 7.6k |
| `openai/gpt-oss-120b` | checklist | 50 | 92% (46/50) | 56% (28/50) | 40% (20/50) | 97% (69/71) | 0.0 | 92% (46/50) | 56% (28/50) | 40% (20/50) | 0 | 226.2k / 85.1k |
| `openai/gpt-oss-120b` | default | 50 | 98% (49/50) | 80% (40/50) | 20% (10/50) | 99% (77/78) | 0.0 | 98% (49/50) | 80% (40/50) | 20% (10/50) | 0 | 211.2k / 78.5k |
<!-- eval:end -->

- **Recall**: bugs with at least one finding on them.
- **Clean fix flagged**: correct fixes that still drew a finding on the changed lines, a false alarm.
- **Net recall**: bug caught *and* fix left alone. This is the number to compare rows by.
- **Precision** is a lower bound: a finding that misses the planted bug can still be a real problem.
- **warning+** counts only `critical` and `warning` findings.

One run per row at temperature 0, so a difference of a case or two is noise. These are well-known fixes that a model may have seen in training. Google has served `gemini-2.5-flash` with `gemini-3.5-flash-lite` since 2026-12-01 ([deprecations](https://ai.google.dev/gemini-api/docs/deprecations)), so the top row was true when measured and cannot be reproduced now.

**What the numbers changed**

- Recall alone is misleading. `gpt-oss-120b` with the first prompt found 49 of 50 bugs and flagged 40 of the 50 correct fixes. Asking for confident defects only (`focused`) cut false alarms to 23 and lost 4 bugs.
- A second model call that confirms each finding raised net recall from 52% to 62%, for about 50% more tokens. It is available as `REVIEW_VERIFY=single`, off by default.
- Letting that second call search the repository (read files, grep, find references) scored 60% at about 3.4 times the tokens of no check. It was not worth it, so CodeBeacon is not an agent.

**Recommended settings:** `MODEL_PROVIDER=groq` and `REVIEW_PROMPT=focused` with both API keys set, so `gemini-3.5-flash-lite` takes over when Groq is out of quota. A review from the fallback raises fewer findings and misses more bugs.

Every model answer is cached in `backend/eval/cache`, so rerunning a row costs nothing and CI checks a five-case sample with no key:

```bash
cd backend && npm run eval -- --smoke
```

## Design decisions and trade-offs

| Decision | Why | What it costs |
| --- | --- | --- |
| Job queue in Postgres (pg-boss), not Redis | One thing to run. The run and its job are written in one transaction, so neither exists without the other. | Throughput is bounded by the database; fine at this size. |
| The queue barely polls | A serverless database can sleep between reviews; the worker is woken in process. | A job left over from a restart can wait 10 minutes. |
| Duplicate and daily-cap checks under a per-installation lock | A burst of webhooks cannot review a commit twice or overshoot the cap. | Deliveries for one installation are admitted one at a time. |
| One model call per file, with context | Cites real line numbers, and one unreadable answer does not lose the rest. | No view across files; a retry redoes every call. |
| Findings recognised by file, line content and wording | The model rewords itself between runs; this survives lines moving. | A heuristic: it can merge two similar findings or let a reworded one through. |
| Repository settings read from the base commit | A pull request cannot loosen its own review. | Changing settings takes effect after merge. |
| Identity from GitHub sign-in, access from GitHub's permission check | Nobody can type someone else's username and read their reviews. Fails closed. | An API call per repository, cached for 10 minutes. |
| Feedback synced on events, not on a timer | GitHub sends no webhook for reactions, and polling would keep the database awake. | A late reaction is counted at the next review or close. |
| Diffs fetched from GitHub when viewed | No source code is stored. | A force-pushed commit may no longer have a diff to show. |

The code under review is written by whoever opened the pull request, so it is treated as untrusted input: it is fenced off in the prompt, mentions in the model's answer are defused before posting, and the bot's only power is to comment.

The reasoning in full is in [`docs/design.md`](docs/design.md).

## Run it locally

You need Node.js 22.12 or newer (or Docker), a [Groq](https://console.groq.com) or [Gemini](https://aistudio.google.com) API key, a Clerk application and a GitHub App.

**1. Clerk:** create an application and turn on GitHub as a sign-in method. Copy its publishable and secret keys.

**2. GitHub App:** [register one](https://github.com/settings/apps/new) with:

- Repository permissions: *Pull requests* read and write, *Issues* read and write, *Checks* read and write, *Contents* read-only.
- Events: *Pull request* and *Issue comment*. Add *Pull request review thread* to update resolved state at once.
- A webhook secret, and a webhook URL that reaches your machine, such as a [smee.io](https://smee.io) or ngrok tunnel ending in `/api/webhook`.

Generate a private key and install the app on a test repository.

**3. Start it with Docker:**

```bash
git clone https://github.com/SinisterNycto/CodeBeacon.git
cd CodeBeacon
cp .env.example .env   # fill in the keys
docker compose up --build
```

**Or without Docker**, with a local PostgreSQL. [`.env.example`](.env.example) explains every setting: its backend part goes in `backend/.env`, its frontend part in `frontend/.env.local`.

```bash
cd backend && npm install && npx prisma migrate deploy && npm run dev
```

```bash
cd frontend && npm install && npm run dev
```

Run the two in separate terminals. The dashboard is at `http://localhost:3000` and the backend at `http://localhost:3001`.

**Tests**

```bash
cd backend && npm run typecheck && npm test
```

```bash
cd frontend && npm run lint && npm test
```

Set `TEST_DATABASE_URL` to an empty, migrated database to include the backend's Postgres and queue tests, as CI does.

## Known limits

- **Your code is sent to the model provider.** Don't install it on code you may not share with Groq or Google under their terms.
- **False alarms are common**, as the benchmark shows. Treat a comment as a question, not a verdict.
- **A sleeping host loses webhooks.** On a free tier that stops idle services, a delivery that arrives while it wakes up times out, and GitHub does not resend it. Comment `@codebeacon-by-swastik review` to ask again.
- **One backend instance.** Rate limits and the identity cache live in memory.
- **Email alerts** need a domain verified with Resend to reach anyone but the account owner.
- **The hosted demo uses a Clerk development instance**, which is capped at 100 users.

More in [`docs/design.md`](docs/design.md#known-limits).

## Repository layout

| Path | What is there |
| --- | --- |
| `backend/src` | Webhook, queue and worker, review engine, model providers, dashboard API |
| `backend/eval` | The benchmark, its recorded answers and results |
| `frontend/src` | Landing page and dashboard |
| `docs` | [Design notes](docs/design.md), [migrations](docs/migrations.md), [deploying](docs/deploy.md), [roadmap](docs/roadmap.md) and phase plans |
