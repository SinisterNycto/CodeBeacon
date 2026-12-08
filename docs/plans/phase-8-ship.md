# Ship implementation plan

**Goal:** A reader who lands on the repository understands in a minute what CodeBeacon does, sees it work, knows how well it works and why it is built this way. The revamp can be deployed by following one checklist.

**Design decisions:**
- **The README says only what the code does.** Every claim is checked against the source or a recorded result before it is committed. The project is not called an agent.
- **The README is the front page, `docs/` is the detail.** Design decisions get a short table with the trade-off each one costs; the reasoning stays in `docs/design.md`.
- **The demo shows real output.** Frames are captured from the running product on real reviews. Nothing is mocked up or redrawn.
- **The diagram is Mermaid in the README.** GitHub renders it, and it is edited like text.
- **The eval table stays generated.** `npm run eval -- --readme` rewrites the block between its two markers; the README keeps them.
- **The deploy checklist is a document, not a script.** Most steps are clicks in dashboards only the owner can reach. It lives in `docs/deploy.md`, with what each step changes and how to check it.
- **Deploy to a new backend in a US region.** Gemini rejected requests from the current Singapore service ("User location is not supported"), and Render cannot change the region of an existing service.

**Architecture:** No application code changes. `docker-compose.yml` and `.env.example` gain the one setting they miss (`REVIEW_VERIFY`). CI gains nothing.

**Tech Stack:** as before. Mermaid for the diagram.

**Spec:** `docs/roadmap.md`, "Phase 8: ship".

## Global Constraints

- Commit messages are lower case, one commit per finished task.
- Nothing is pushed, merged into `main`, deployed or changed on a hosted service without the owner's approval for that step.
- No model cost or token counts are presented as a product feature. The eval table keeps its token column: it is a benchmark result, not a user's bill.
- No secrets, email addresses or private repository content in any committed file or image, unless the owner approves the image.

## Review Focus

- A reader who follows the setup steps on a fresh clone ends up with a working app, or is told exactly which account or key is missing. (Task 2)
- A live link that leads to the old version of the site is not presented as the revamp. (Tasks 2 and 4)
- A webhook that arrives while a free backend is asleep is not silently lost without the reader knowing it can be. (Tasks 2 and 4)
- The checklist can be followed top to bottom without a step depending on a later one. (Task 4)

---

### Task 1: the settings compose and the example env miss

**Files:**
- Modify: `docker-compose.yml`, `.env.example`

- [ ] **Step 1:** Compare the variables `backend/src/config.ts` reads with both files.
- [ ] **Step 2:** Add `REVIEW_VERIFY` to both.
- [ ] **Step 3: Verify:** every variable `config.ts` reads is in `.env.example` (`PORT` and `REPO_ACCESS_TTL_MS` excepted: the platform sets one, tests the other).
- [ ] **Step 4: Commit** `fix: pass the second check setting through compose and the example env`

### Task 2: rewrite the README

**Files:**
- Modify: `README.md`

Sections, in order: one-paragraph description and live link; demo; what it does; architecture diagram; evaluation (headline, table, how to read it); design decisions and trade-offs; running it locally (GitHub App, Clerk, env, Docker or Node); configuring a repository; known limits; project layout and docs.

- [ ] **Step 1:** Write it. Drop the old "future improvements" list: its Redis queue contradicts the pg-boss queue that exists.
- [ ] **Step 2: Verify each claim** against the file that implements it; check every relative link resolves; check the eval table is unchanged by `npm run eval -- --readme`.
- [ ] **Step 3: Commit** `docs: rewrite the readme around how it works and how well`

### Task 3: demo GIF

**Files:**
- Create: `docs/assets/demo.gif`
- Modify: `README.md`

Frames: the review comments on a pull request, then the dashboard overview, a repository's pull requests and a review beside its diff. Capturing needs the owner signed in (the test repository is private) and their approval of the frames.

- [ ] **Step 1:** Capture the frames from the running product.
- [ ] **Step 2:** Assemble the GIF, under 5 MB, 1200 pixels wide at most.
- [ ] **Step 3:** The owner looks at it.
- [ ] **Step 4: Commit** `docs: add a demo of a review and the dashboard`

### Task 4: deploy checklist

**Files:**
- Create: `docs/deploy.md`

It covers, in order: push and CI; database (a new one next to the backend, or the existing one with the steps in `docs/migrations.md`); the backend service in a US region from the Dockerfile, with its variables; the free tier sleeping and what that does to webhooks; GitHub App webhook URL and events; Clerk (a production instance needs a domain you own); Vercel variables; merge to `main`; checks after deploy; rolling back.

- [ ] **Step 1:** Write it from the deploy notes and the vendors' documentation.
- [ ] **Step 2: Verify:** every required variable in `config.ts` appears; commands match `backend/Dockerfile` and `package.json`.
- [ ] **Step 3: Commit** `docs: add the deploy checklist`

### Task 5: verify and record

- [ ] **Step 1:** `cd backend && TEST_DATABASE_URL=... npm run typecheck && npm test && npm run build && npm run eval -- --smoke`
- [ ] **Step 2:** `cd frontend && npm run lint && npm test && npm run build`
- [ ] **Step 3:** Update `docs/roadmap.md` with the result. Commit `docs: record what shipping left to do`.
- [ ] **Step 4:** Update the status in the local working notes.
