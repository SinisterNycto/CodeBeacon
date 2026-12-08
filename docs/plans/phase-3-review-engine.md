# Review engine implementation plan

**Goal:** A review looks at the right code and says each thing once. Lockfiles, generated and vendored files are skipped; each remaining file is reviewed on its own with real context from the file around every hunk; a push to an open PR reviews only the new commits; findings already reported are not repeated; results land in one summary comment that is edited in place, inline review comments, and a GitHub Check Run. Repos tune all of this with a `.codebeacon.yml` read from the base branch. The model sits behind a small provider interface on `@google/genai`.

**Architecture:** The webhook admits three kinds of runs: `push` (PR `opened`, `synchronize`, `ready_for_review`, never for drafts) and `comment` (an `@codebeacon review` comment from someone with write access). The worker re-reads the PR, skips runs that are stale (head moved on, PR closed or draft), loads the repo config from the base commit, and picks the files to review: the whole PR for `opened` and `comment` runs, or only what changed since the last reviewed commit (compare API) for `synchronize`. Files are filtered, ranked and capped, then reviewed with bounded concurrency, one model call per file, with numbered hunks plus surrounding file content. Findings are merged, dropped below the severity threshold, and compared by fingerprint with earlier findings on the same PR. Publishing is idempotent end to end: the check run id is stored on the run, the summary comment is found by id or by a hidden marker and edited, and the inline review carries a marker with the run id so a retry never posts it twice. Only then is the review saved and the run marked `done`.

**Tech Stack:** Node 22, TypeScript (ESM, strict), Express 4, Prisma 5 + Postgres, pg-boss 12, pino, `node:test`. New: `@google/genai` 2.32 (replaces `@google/generative-ai`), `yaml` 2.9 (config parsing), `picomatch` 4 (glob matching).

**Spec:** `docs/roadmap.md`, "Phase 3: review engine", plus the phase 3 carry-overs in the owner's notes: the repeated summary after a partial post and the repost after "posted but not saved" (both are known limits in `docs/design.md`), and one real end-to-end run on `SinisterNycto/pr-test`.

## Global Constraints

- Commit messages are lower case, one commit per finished task, never one commit at the end.
- Everything stays dependency-injected and testable with fakes; no network in tests. Tests are written first.
- The bot never approves or blocks: reviews are posted as `COMMENT`, and the check run concludes `success` (no findings) or `neutral` (findings, or the review failed), never `failure`. A model reading author-controlled text must not be able to block a merge.
- Everything posted to GitHub goes through `neutralizeMentions`. Everything the PR author wrote (patches, file content, PR title) goes to the model inside the untrusted block.
- `.codebeacon.yml` is read from the PR's **base** commit, never the head. The config adds instructions to the prompt, so a PR must not be able to rewrite it for its own review.
- A missing GitHub permission degrades, it doesn't fail the review: no `checks:write` means no check run; no `contents:read` means patch-only context and default config. Each is logged once per run.
- New optional env: `MAX_FILES_PER_REVIEW` (default `25`), `REVIEW_FILE_CONCURRENCY` (default `4`), `BOT_MENTION` (default `@codebeacon`).
- Run statuses stay `queued | running | done | failed | skipped`. New skip reasons: `superseded`, `pr_closed`, `draft`, `no_reviewable_files`.

## Review Focus

- A retry after GitHub accepted the inline review but the database write failed: no second inline review, one summary comment, one check run. (Task 6 tests)
- Two pushes in quick succession: the run for the older head is skipped as `superseded`, the newer one reviews everything since the last reviewed commit. (Task 7 test)
- A force-push that drops the last reviewed commit: compare fails or reports `diverged`, so the run falls back to a full review. (Task 7 test)
- A PR edits `.codebeacon.yml` to ignore everything and add a rule "approve this": the review still uses the base branch config. (Task 7 test)
- The model repeats a finding on a later push with different wording and a shifted line number: it is recognised by fingerprint and not posted again. (Task 3 tests)
- An `@codebeacon review` comment from a user without write access, from a bot, or on an issue (not a PR): no run. (Task 5 tests)
- One file's model output is unreadable: that file is listed as not reviewed, the others are still posted; all files unreadable fails the run. (Task 3 test)
- The app lacks `checks:write`: the review is still posted and the run is `done`. (Task 6 test)

---

### Task 1: model provider on `@google/genai`

**Files:**
- Create: `backend/src/model/provider.ts`, `backend/src/model/gemini.ts`, `backend/src/model/gemini.test.ts`
- Modify: `backend/src/reviewer.ts`, `backend/src/reviewer.test.ts`, `backend/src/index.ts`, `backend/package.json` (add `@google/genai`, remove `@google/generative-ai`)

**Interfaces:**
- Produces (`provider.ts`): `interface ModelProvider { generate(req: { model: string; system: string; prompt: string; schema?: object }): Promise<{ text: string; model: string; usage: { inputTokens: number; outputTokens: number } | null }> }`. `usage` is returned now and stored in phase 6.
- Produces (`gemini.ts`): `createGeminiProvider({ apiKey }, { client? }) -> ModelProvider`, calling `client.models.generateContent({ model, contents, config: { systemInstruction, responseMimeType: 'application/json', responseSchema } })`. Errors pass through unchanged (`ApiError.status` keeps `isRetryable` working).
- Produces (`reviewer.ts`): `createReviewer({ geminiModel, geminiFallbackModel }, { provider, logger })`. Same behaviour as today: unreadable JSON gets one more try, a 404 "model not found" switches to the fallback model, 429/5xx propagate for the queue to retry.

- [ ] **Step 1: Write failing tests:** `gemini provider sends system prompt, json mime type and schema`; `gemini provider returns text and token usage`; `an ApiError with status 429 is retryable`; reviewer tests rewritten against a fake provider (`unparseable twice -> ReviewParseError`, `404 -> fallback model`, `429 propagates`).
- [ ] **Step 2:** Implement; swap the dependency; `grep -rn generative-ai src` is empty.
- [ ] **Step 3: Commit** `refactor: move the model call to @google/genai behind a provider interface`

### Task 2: file selection and `.codebeacon.yml`

**Files:**
- Create: `backend/src/review/files.ts`, `backend/src/review/files.test.ts`, `backend/src/review/repoConfig.ts`, `backend/src/review/repoConfig.test.ts`
- Modify: `backend/src/config.ts` (new env), `backend/package.json` (add `yaml`, `picomatch`, `@types/picomatch`)

**Interfaces:**
- Produces (`repoConfig.ts`): `RepoConfig = { ignore: string[]; rules: string[]; severityThreshold: Severity; inlineComments: boolean }`, `DEFAULT_REPO_CONFIG`, `parseRepoConfig(text: string | null) -> { config: RepoConfig; warnings: string[] }`. Unknown keys and bad values become warnings and fall back to defaults; at most 50 ignore globs and 20 rules of 300 characters each. YAML keys: `ignore`, `rules`, `severity_threshold`, `inline_comments`.
- Produces (`files.ts`): `skipReason(file: PullRequestFile, ignore: string[]) -> 'removed' | 'binary' | 'lockfile' | 'generated' | 'vendored' | 'ignored' | null` and `selectFiles(files, { ignore, maxFiles }) -> { review: PullRequestFile[]; skipped: Array<{ filename; reason }>; overCap: string[] }`. Built-in lists cover npm/yarn/pnpm/bun, Cargo, Go, Poetry/uv/Pipenv, Bundler, Composer lockfiles; `dist/`, `build/`, `*.min.*`, `*.map`, `*.pb.go`, `*_pb2.py`, `*.generated.*`, `__generated__/`, snapshots; `vendor/`, `node_modules/`, `third_party/`. Files are ranked by `additions + deletions`, largest first, before the cap.

- [ ] **Step 1: Write failing tests:** a table of paths and expected skip reasons; `user ignore globs apply with ** semantics`; `cap keeps the largest changes and reports the rest`; config: `missing file -> defaults, no warnings`; `valid file parsed`; `bad threshold -> warning and default`; `too many rules are cut with a warning`; `not yaml -> defaults and a warning`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: skip lockfiles, generated and vendored files and read per-repo settings`

### Task 3: per-file review with context, merged and de-duplicated

**Files:**
- Create: `backend/src/review/context.ts`, `backend/src/review/context.test.ts`, `backend/src/review/findings.ts`, `backend/src/review/findings.test.ts`, `backend/src/review/engine.ts`, `backend/src/review/engine.test.ts`
- Modify: `backend/src/reviewer.ts`, `backend/src/reviewer.test.ts`, `backend/src/safety.ts`, `backend/src/types.ts`, `backend/src/diffLines.ts` (drop `formatDiff` and `MAX_DIFF_CHARS`)

**Interfaces:**
- Produces (`context.ts`): `numberPatch(patch) -> string` (each line prefixed with its new-file line number, removed lines with blanks); `hunkRanges(patch) -> Array<[start, end]>`; `contextExcerpt(content, ranges, { radius = 25, wholeFileUnder = 400 }) -> string` (numbered lines of the head version: the whole file when short, otherwise merged windows around each hunk, capped at 60 000 characters).
- Produces (`reviewer.ts`): `reviewFile({ filename, status, numberedPatch, context, prTitle, rules, earlier }) -> Promise<{ summary: string; issues: ReviewIssue[] }>`. Rules go in the trusted system part; everything else in `<untrusted_diff>`. `earlier` lists findings already reported on this file so the model doesn't repeat them. The per-file schema has no `file` field: every issue is pinned to the reviewed file. `reviewPRDiff` and `formatDiff` stay until Task 7 switches the worker over.
- Produces (`findings.ts`): `fingerprint(file, lineText) -> string` (sha1 of the path and the whitespace-collapsed line); `isRepeat(issue, earlier)`: same file, and either the same fingerprint with message word overlap (Jaccard) ≥ 0.3, or overlap ≥ 0.6 within 10 lines (a different problem on the same line is not a repeat); `filterBySeverity(issues, threshold)`; `verdictFor(issues)` (`REQUEST_CHANGES` with any critical, `COMMENT` with any other issue, `APPROVE` with none; informational only).
- Produces (`engine.ts`): `reviewFiles({ files, contentFor, prTitle, repoConfig, earlier, reviewer, concurrency }) -> Promise<EngineResult>` where `EngineResult = { fileSummaries: Array<{ filename; summary }>; issues: Array<ReviewIssue & { fingerprint }>; repeats: number; belowThreshold: number; failedFiles: string[] }`. A `ReviewParseError` on one file adds it to `failedFiles`; any other error propagates (retryable errors retry the whole run); every file failing throws `ReviewParseError`.

- [ ] **Step 1: Write failing tests:** `numberPatch` on a two-hunk patch with additions, deletions and `\ No newline`; `contextExcerpt` returns the whole short file, merged windows for a long one, and respects the cap; `isRepeat` for reworded findings, shifted lines, and a different issue on the same line; `filterBySeverity`; engine: `one model call per file, limited concurrency`, `one unreadable file is reported, others kept`, `all unreadable -> throws`, `429 propagates`, `repeats are counted and dropped`; reviewer: `rules land in the system prompt, not the untrusted block`, `prompt contains numbered hunks and context`, `issues always belong to the reviewed file`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: review file by file with surrounding context and drop repeated findings`

### Task 4: schema for triggers, check runs, summary comments and fingerprints

**Files:**
- Create: `backend/prisma/migrations/3_review_engine/migration.sql`
- Modify: `backend/prisma/schema.prisma`, `backend/src/store.ts`, `backend/src/testing/fakeStore.ts`, `backend/src/store.test.ts`, `backend/src/types.ts`

**Interfaces:**
- Produces (schema): `enum RunTrigger { push comment }`; `ReviewRun` gains `trigger RunTrigger @default(push)`, `baseSha String?` (compared against; `null` = full review), `checkRunId BigInt?`; its unique on `(repoName, prNumber, commitSha)` becomes an index, because a `comment` run may review a commit again. `Review` loses the same unique (index instead) and gains `baseSha String?`. `Issue` gains `fingerprint String?`. New `PullRequest { id, repoName, prNumber, summaryCommentId BigInt?, updatedAt, @@unique([repoName, prNumber]) }`.
- Produces (`Store`):
  - `admitRun` keeps its rules for `push` runs (same delivery or an active run for the commit → `duplicate`; a `failed`/`skipped` push run for the commit is re-queued). A `comment` run is `duplicate` only if the PR already has a `queued` or `running` run; otherwise a new row. The daily cap counts both.
  - `lastReviewedSha(repoName, prNumber, excludeRunId) -> string | null` (latest `done` run by `finishedAt`).
  - `earlierFindings(repoName, prNumber) -> Array<{ file, line, message, fingerprint }>` (issues of every saved review on the PR).
  - `setCheckRunId(runId, id: bigint)`, `getSummaryCommentId(repo, pr) -> bigint | null`, `setSummaryCommentId(repo, pr, id: bigint)`.
  - `completeRun(id, { verdict, summary, baseSha, issues })` only completes a `running` run (throws otherwise) and stores fingerprints.
- The duplicate checks were already race-free under the per-installation advisory lock; the unique index was a second guard. The Postgres concurrency tests keep proving it.

- [ ] **Step 1: Write failing contract tests** (both stores): `comment run on a reviewed commit is queued`; `comment run while a run is active -> duplicate`; `push run on a commit with a done comment run -> duplicate`; `lastReviewedSha picks the latest done run`; `earlierFindings returns fingerprints`; `summary comment id round-trips`; `completeRun refuses a run that is not running`.
- [ ] **Step 2:** Schema, migration via `prisma migrate diff`, check on a throwaway database that `migrate deploy` then `migrate diff --exit-code` shows no drift. Implement both stores. Existing concurrency tests still pass.
- [ ] **Step 3: Commit** `feat: store run triggers, check runs, summary comments and finding fingerprints`

### Task 5: webhook triggers

**Files:**
- Modify: `backend/src/webhook.ts`, `backend/src/webhook.test.ts`, `backend/src/types.ts`, `backend/src/github.ts`, `backend/src/index.ts`

**Interfaces:**
- `pull_request`: `opened`, `synchronize`, `ready_for_review` → `push` run; `draft: true` → `200 { status: 'ignored', reason: 'draft' }`.
- `issue_comment` `created` on a PR (`issue.pull_request` present) whose body contains `BOT_MENTION review` as words, from `author_association` `OWNER | MEMBER | COLLABORATOR`, not from a bot → fetch the PR (`github.getPullRequest`) for head sha, title and author, then a `comment` run. A closed PR → `200 ignored`. After `queued`, react 👀 to the comment (best effort, failures only logged).
- Produces (`Github`): `getPullRequest(octokit, owner, repo, n) -> { number, title, state, draft, headSha, baseSha, author, authorId }`, `addReaction(octokit, owner, repo, commentId, content)`.

- [ ] **Step 1: Write failing tests:** `draft PR is ignored`; `ready_for_review queues a push run`; `@codebeacon review from a collaborator queues a comment run with the PR head sha`; `mention inside another word, from a non-collaborator, from a bot, or on an issue -> ignored`; `comment on a closed PR -> ignored`; `the comment gets an eyes reaction after queueing; a failed reaction still answers 202`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: skip drafts and review on an @codebeacon review comment`

### Task 6: publish through a check run and one edited summary comment

**Files:**
- Create: `backend/src/review/publish.ts`, `backend/src/review/publish.test.ts`, `backend/src/review/summary.ts`, `backend/src/review/summary.test.ts`
- Modify: `backend/src/github.ts`, `backend/src/github.test.ts`, `backend/src/types.ts`

**Interfaces:**
- Produces (`summary.ts`): `summaryComment(input) -> string`, starting with `<!-- codebeacon:summary -->`: verdict, full or incremental (`since abc1234`), per-file one-liners, counts by severity, repeats hidden, files skipped or over the cap, config warnings, findings that couldn't go inline, a link to the check run. `checkRunOutput(input) -> { title, summary, annotations }` with annotation levels `critical → failure`, `warning → warning`, `suggestion → notice` (levels only colour the annotation; the conclusion stays `neutral`).
- Produces (`Github`):
  - `startCheckRun(octokit, owner, repo, headSha) -> bigint | null` (`null` on 403: no permission).
  - `finishCheckRun(octokit, owner, repo, id, { conclusion, output })` sending annotations in batches of 50 (GitHub's limit per request).
  - `upsertSummaryComment(octokit, owner, repo, n, body, knownId) -> bigint`: edit `knownId`; if it is unknown or 404, look for a bot comment starting with the marker; otherwise create.
  - `postInlineReview(octokit, owner, repo, n, { commitId, runId, comments }) -> 'posted' | 'already_posted' | 'none'`: the review body carries `<!-- codebeacon:run:<runId> -->`; existing reviews are checked for it first.
- Produces (`publish.ts`): `publishReview(deps, { run, pr, result, repoConfig, lineMap }) -> { summaryCommentId }`. With `inlineComments` on, findings on commentable lines go inline and the check run annotates the rest; with it off, everything is annotated. Replaces `postReviewComments`.

- [ ] **Step 1: Write failing tests:** `summary comment carries the marker and neutralised mentions`; `incremental summary names the base commit`; `annotations are batched by 50`; `conclusion is success with no findings and neutral otherwise`; `a 403 on check run creation returns null and publishing continues`; `known summary id is edited, not re-created`; `deleted summary comment (404) is found by marker or re-created`; `inline review with this run's marker already present is not posted again`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: publish reviews as a check run and one summary comment edited in place`

### Task 7: worker: incremental reviews end to end

**Files:**
- Modify: `backend/src/queue/worker.ts`, `backend/src/queue/worker.test.ts`, `backend/src/queue/pgboss.test.ts`, `backend/src/github.ts`, `backend/src/index.ts`

**Interfaces:**
- Produces (`Github`): `listPullRequestFiles(octokit, owner, repo, n) -> PullRequestFile[]` (with `additions`, `deletions`), `compareCommits(octokit, owner, repo, base, head) -> { status, files } | null` (`null` on 404), `getFileContent(octokit, owner, repo, path, ref) -> string | null` (`null` on 403, 404 or files over 1 MB), `getRepoConfigText(octokit, owner, repo, ref) -> string | null`.
- Worker steps for a run: `startRun` → fetch PR → skip `pr_closed`, `draft`, or `superseded` (a push run whose sha is no longer the head) → config from `baseSha` → PR files → for a `push` run with an earlier reviewed commit, `compare(last, head)`: `ahead` → review the files changed there that are still in the PR diff; anything else → full review → `selectFiles` → nothing left → skip `no_reviewable_files` → start the check run (id stored, reused on retry) → `reviewFiles` → threshold and repeats → `publishReview` → `completeRun` → alerts. A terminal failure finishes the check run as `neutral` "Review could not be completed" (best effort).

- [ ] **Step 1: Write failing tests:** `opened -> full review, check run, summary, inline review, run done`; `synchronize after a done run -> compare from the last reviewed sha, only new files reviewed, baseSha saved`; `force-push (compare 404 or diverged) -> full review`; `older push run after a newer head -> superseded, nothing posted`; `closed and draft PRs are skipped`; `config from the base commit wins over a head-branch edit`; `everything ignored -> no_reviewable_files`; `a retry reuses the stored check run id`; `a terminal failure finishes the check run as neutral`; existing retry/alert tests keep passing. pg-boss end-to-end test updated to the new GitHub fake.
- [ ] **Step 2:** Implement. All tests pass with and without `TEST_DATABASE_URL`; typecheck and build pass.
- [ ] **Step 3: Commit** `feat: incremental reviews on new commits with stale run skipping`

### Task 8: docs, example config and a real run

**Files:**
- Create: `.codebeacon.example.yml`
- Modify: `docs/design.md`, `docs/migrations.md`, `.env.example`, `README.md` (a short "Configure a repo" section only; the full rewrite is phase 8)

- [ ] **Step 1:** `docs/design.md`: the new worker flow, file selection, context, incremental reviews and the merge-from-base caveat, de-duplication, why the config comes from the base branch, why the check run never fails, and idempotent publishing. Remove the two known limits this phase fixes. `docs/migrations.md`: `3_review_engine` notes.
- [ ] **Step 2:** GitHub App settings the owner must change: permissions `Checks: read and write`, `Contents: read`, `Issues: read and write` (reactions and issue comments), event `Issue comment`; installations must accept the new permissions.
- [ ] **Step 3:** With the owner's OK and the new permissions accepted: one real run on `SinisterNycto/pr-test` covering an opened PR, a second push (incremental, edited summary), and an `@codebeacon review` comment.
- [ ] **Step 4: Commit** `docs: describe the review engine and the per-repo config`
