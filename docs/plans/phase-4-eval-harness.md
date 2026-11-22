# Evaluation harness implementation plan

**Goal:** Know how good a review is, in numbers, and choose the model and prompt on those numbers. A benchmark built from real bug-fix commits in open-source projects turns each fix around into a buggy pull request; the lines the fix changed are the ground truth. `npm run eval` sends every case through the real review engine and reports recall, precision and false positives per model and prompt. The results go in the README, and a small replayed eval runs in CI. Along the way the backend gets a second model provider (Groq) and named prompts, both chosen by env, so production can move off the shared Gemini key to whatever the eval says works.

**Change of plan (2026-11-22, owner):** the second provider is Groq, not OpenRouter. Task 1 first shipped an OpenRouter provider; it is replaced by a Groq provider in the same place (`src/model/groq.ts`), and the candidate models are Groq's gpt-oss models.

**Architecture:** A case is one real bug fix, stored as JSON under `backend/eval/cases/`: where it came from, and per changed source file the buggy file content and the *reversed* fix patch (fixed → buggy), plus the buggy line numbers the fix touched. Cases are built once by `npm run eval:build` from two published bug datasets, BugsInPy (Python) and BugsJS (JavaScript), which list real fix commits with the test changes already split off; they are committed so every run sees the same benchmark. The runner calls `reviewFiles` from `src/review/engine.ts`, the same function the worker uses, with the buggy content as the head version. A finding hits a case when it lands within 3 lines of a ground-truth line in the same file. Model calls go through two wrappers: a throttle (requests per minute, retry on 429 with backoff) and a response cache keyed by a hash of the request, stored as small JSON files in `backend/eval/cache/` and committed. A rerun is free, a run cut off by a daily quota resumes where it stopped, and CI replays the cache with no key and no network.

**Tech Stack:** Node 22, TypeScript (ESM, strict), `node:test`, `tsx`. No new dependencies: OpenRouter is called with `fetch`, patches are parsed by hand.

**Spec:** `docs/roadmap.md`, "Phase 4: evaluation harness", plus the owner's request from 2026-11-22: add a second provider next to Gemini (first OpenRouter, then Groq: OpenAI-compatible `/chat/completions` with a strict JSON schema response format), pick provider and model by env, and let the eval choose the model on measured precision and recall.

## Global Constraints

- Commit messages are lower case, one commit per finished task, never one commit at the end.
- No network in `npm test`. Providers take an injected `fetch` or client; the eval's own tests use fake providers and fixture patches.
- The eval never touches the database, GitHub or the queue. It imports the engine, the reviewer and the providers only.
- Production behaviour without new env is unchanged: `MODEL_PROVIDER` defaults to `gemini`, `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL` keep working.
- The eval measures exactly the model it names: no fallback model during an eval run.
- Model answers are recorded with the request hash only, never the API key or the prompt.
- Cases contain code from open-source projects; `backend/eval/README.md` lists each source project and its license.
- New optional env: `MODEL_PROVIDER` (`gemini` | `groq`), `GROQ_API_KEY` (required when the provider is `groq`), `REVIEW_MODEL`, `REVIEW_FALLBACK_MODEL`, `REVIEW_PROMPT` (default `default`). `GEMINI_API_KEY` becomes required only for the `gemini` provider.

## Review Focus

- Groq rejects output that breaks the schema with a 400 `json_validate_failed`: that is an unreadable answer (`ReviewParseError`, asked once more, then the file is skipped), not a failed run. (Task 1 test)
- Groq's free tier allows 8K tokens a minute on gpt-oss: a 429 carries `retry-after`, which the eval's throttle waits for; a daily token or request limit stops the run instead. (Task 1 and Task 4 tests)
- Reversing a patch with `\ No newline at end of file` and hunks that only add or only remove lines gives correct buggy-side line numbers. (Task 3 tests)
- A fix that only adds lines (a missing check): the ground truth is the buggy lines on either side of where the fix inserts. (Task 3 test)
- An unreadable model answer is retried once by the reviewer; the cache must not hand the same bad answer back for the retry when recording, and must replay both answers in order. (Task 4 test)
- A daily quota hit halfway through a run: the run stops with what it has, nothing already answered is asked again on the next run. (Task 4 test)
- The PR title shown to the model must not leak the fix (the fix commit message is never used). (Task 3 test)

---

### Task 1: Groq provider and model choice by env

**Files:**
- Create: `backend/src/model/groq.ts`, `backend/src/model/groq.test.ts`, `backend/src/model/index.ts`
- Modify: `backend/src/model/provider.ts` (add `temperature?: number`), `backend/src/model/gemini.ts`, `backend/src/model/gemini.test.ts`, `backend/src/config.ts`, `backend/src/config.test.ts`, `backend/src/reviewer.ts`, `backend/src/reviewer.test.ts`, `backend/src/index.ts`, `.env.example`, `docker-compose.yml`

**Interfaces:**
- Produces (`groq.ts`): `createGroqProvider({ apiKey, baseUrl? }, { fetch? }) -> ModelProvider`. POST `https://api.groq.com/openai/v1/chat/completions` with `{ model, messages: [system, user], temperature, response_format: { type: 'json_schema', json_schema: { name: 'review', strict: true, schema } } }`, a 120 s timeout. Returns `choices[0].message.content`, `usage.prompt_tokens/completion_tokens`. A non-2xx answer or a body `error` throws `ModelHttpError { status, message, retryAfterSeconds }`; `json_validate_failed` throws `ReviewParseError`.
- Produces (`model/index.ts`): `createModelProvider(config) -> ModelProvider` picking by `config.modelProvider`.
- Produces (`config.ts`): `modelProvider`, `groqApiKey`, `reviewModel`, `reviewFallbackModel`, `reviewPrompt` replace `geminiModel` / `geminiFallbackModel`. Defaults: gemini -> `gemini-3.8-flash` / `gemini-2.5-flash` (from `GEMINI_*` if set); groq -> `openai/gpt-oss-120b` / `openai/gpt-oss-20b` (a separate rate limit per model, so the fallback still answers when the big model is limited).
- Reviewer: `createReviewer({ reviewModel, reviewFallbackModel, reviewPrompt })`, sends `temperature: 0` (a review should not change between two identical runs, and the eval needs repeatable answers).
- `FILE_REVIEW_SCHEMA` gains `additionalProperties: false` at both levels (OpenAI-style strict mode requires it; Gemini accepts it).

- [ ] **Step 1: Write failing tests:** `groq sends system and user messages and a strict json schema`; `groq returns content and token usage`; `a 429 is retryable and keeps retry-after`; `json_validate_failed is an unreadable answer`; `a 200 with an error body throws`; `missing content is an empty string, not a crash`; config: `groq needs GROQ_API_KEY and defaults to gpt-oss`, `GEMINI_MODEL still sets the gemini model`, `unknown MODEL_PROVIDER is rejected`; reviewer: `requests use temperature 0`.
- [ ] **Step 2:** Implement; `index.ts` uses `createModelProvider`.
- [ ] **Step 3: Commit** `feat: openrouter provider and model choice by env`, then `feat: replace the openrouter provider with groq`

### Task 2: named review prompts

**Files:**
- Create: `backend/src/review/prompts.ts`, `backend/src/review/prompts.test.ts`
- Modify: `backend/src/reviewer.ts`, `backend/src/reviewer.test.ts`, `backend/src/config.ts`

**Interfaces:**
- Produces (`prompts.ts`): `PROMPTS: Record<PromptId, { id; description; system(rules: string[]): string }>` with
  - `default`: today's prompt, unchanged.
  - `focused`: report only defects that would make the code behave wrongly, each with the concrete input or state that triggers it; no suggestions; at most 5 issues. Aimed at precision.
  - `checklist`: walk the change against a fixed list (wrong condition or operator, off-by-one, wrong variable, missing null or empty check, unhandled error, resource not released, wrong return value, broken edge case) before answering. Aimed at recall.
  Every prompt ends with the same injection guard and repo rules section. `isPromptId(x)`.
- Reviewer takes `reviewPrompt: PromptId`; config rejects an unknown `REVIEW_PROMPT`.

- [ ] **Step 1: Write failing tests:** `every prompt keeps the injection guard and the line-number rule`; `repo rules land in every prompt`; `default prompt text is unchanged`; `reviewer uses the configured prompt`; `unknown REVIEW_PROMPT is rejected`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: named review prompts selectable by env`

### Task 3: benchmark cases from real bug fixes

**Files:**
- Create: `backend/src/eval/patch.ts`, `backend/src/eval/patch.test.ts`, `backend/src/eval/cases.ts`, `backend/src/eval/cases.test.ts`, `backend/src/eval/build.ts`, `backend/src/eval/sources.ts`, `backend/eval/sources.json`, `backend/eval/cases/*.json`, `backend/eval/README.md`
- Modify: `backend/package.json` (`eval:build`), `backend/tsconfig.build.json` (exclude `src/eval/**`)

**Interfaces:**
- Produces (`patch.ts`): `splitFilePatches(gitDiff) -> Array<{ filename; patch }>` (a `git diff` with several files into per-file hunks without headers, the format GitHub's API gives); `reversePatch(patch) -> string` (swap `+`/`-` and the hunk ranges); `groundTruthLines(reversedPatch) -> number[]`: new-side line numbers of `+` lines, and for a hunk run that only removes lines, the new-side lines just before and after it; `changedLineCount(patch)`.
- Produces (`cases.ts`): `EvalCase = { id; source: 'bugsinpy' | 'bugsjs'; project; bug; repoUrl; fixCommit; language; files: Array<{ filename; buggyContent; patch; groundTruth: number[] }> }`, `loadCases(dir, { ids? }) -> EvalCase[]` (validated, sorted by id), `prTitleFor(c)` = `Update <basenames>`.
- Produces (`build.ts`, CLI `npm run eval:build [-- --discover]`):
  - BugsInPy: read `bug.info` (`buggy_commit_id`, `fixed_commit_id`) and `bug_patch.txt` (the fix with tests removed) from `soarsmu/BugsInPy`, buggy content from `raw.githubusercontent.com` at the buggy commit.
  - BugsJS: compare the `Bug-N` and `Bug-N-fix` tags in `BugsJS/<project>` (the fix tag holds the source fix only), buggy content at `Bug-N`.
  - Filters: 1 or 2 changed source files, at most 20 changed lines, at least one line the fix removed or changed (a fix that only adds a whole feature has nothing in the buggy code to point at), every file under 2 000 lines.
  - `--discover` lists the bugs that pass the filters; `eval/sources.json` is the chosen list (about 40 cases, at most 4 per project, both languages); the default mode fetches those and writes `eval/cases/<id>.json`. Uses `GITHUB_TOKEN` if set, for the API rate limit.

- [ ] **Step 1: Write failing tests:** `reversePatch` on a two-hunk patch with `\ No newline`, swaps ranges and signs and reversing twice is identity; `groundTruthLines` for a changed line, a pure insertion in the fix, and two hunks; `splitFilePatches` on a multi-file git diff; `loadCases` rejects a case whose ground truth is outside the buggy file; `prTitleFor` never contains the fix message.
- [ ] **Step 2:** Implement; run discovery, choose `sources.json`, build the cases, spot-check five of them by hand against the upstream commits.
- [ ] **Step 3: Commit** `feat: build eval cases from real bug fixes in bugsinpy and bugsjs`

### Task 4: the eval runner

**Files:**
- Create: `backend/src/eval/score.ts`, `backend/src/eval/score.test.ts`, `backend/src/eval/cache.ts`, `backend/src/eval/cache.test.ts`, `backend/src/eval/throttle.ts`, `backend/src/eval/throttle.test.ts`, `backend/src/eval/run.ts`, `backend/src/eval/run.test.ts`, `backend/src/eval/report.ts`, `backend/src/eval/report.test.ts`, `backend/src/eval/cli.ts`
- Modify: `backend/package.json` (`eval`)

**Interfaces:**
- Produces (`score.ts`): `scoreCase(c, findings, { tolerance = 3 }) -> { caught; hits; falsePositives; findings }`; `summarize(caseScores) -> { cases; caught; recall; findings; hits; precision; falsePositivesPerCase; failedFiles; errors }`, computed for all findings and again for `critical` + `warning` only.
- Produces (`cache.ts`): `withCache(provider, { dir, mode: 'record' | 'replay' }) -> ModelProvider`. Key: sha256 of `{ model, system, prompt, schema, temperature }` plus how many times this run has already asked that key (so the reviewer's second try after an unreadable answer gets its own entry). `replay` throws `CacheMissError` on a miss.
- Produces (`throttle.ts`): `withThrottle(provider, { rpm, retries = 4, sleep? })`: spaces calls, retries 429 and 5xx with backoff (honours `retry-after` when the error carries it), then rethrows. A 429 that says the daily limit is used up is not retried: it throws `QuotaExhaustedError`.
- Produces (`run.ts`): `runEval({ cases, provider, model, prompt, logger }) -> RunResult`: per case `reviewFiles` with concurrency 1, no repo rules, threshold `suggestion`, no earlier findings, no fallback model; `QuotaExhaustedError` stops the run and marks it incomplete; any other error marks that case `error` and goes on. Token usage and time per case are kept.
- Produces (`report.ts`): `markdownTable(results)`, `writeResult(dir, result)` -> `eval/results/<model>__<prompt>.json` (overwritten by a newer run of the same pair), `resultsTable(dir)` for the README.
- CLI: `npm run eval -- --model <id>[,<id>] --prompt <id>[,<id>|all] [--provider groq|gemini] [--cases <ids>] [--limit n] [--rpm n] [--replay] [--smoke]`. Prints the table and per-case misses. `--smoke` = `--replay` over the cases in `eval/smoke.json`, compared with `eval/results/smoke.json`; any difference or cache miss exits 1 with a message saying how to re-record.

- [ ] **Step 1: Write failing tests:** score: `a finding 3 lines off still hits, 4 lines off does not`; `finding in another file is a false positive`; `two findings on the same bug: one case caught, two hits`; `precision is undefined (shown as n/a) with no findings`; cache: `record then replay gives the same answers without calling the provider`; `the second identical request gets its own entry`; `replay miss throws CacheMissError`; throttle: `429 retried then succeeds`, `daily quota stops at once`, `calls are spaced by rpm`; run: `runs the real engine over a case with a fake provider and scores it`; `one case erroring does not stop the run`; `quota exhausted stops the run as incomplete`; report: `table has one row per model and prompt`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3: Commit** `feat: eval runner reporting recall, precision and false positives`

### Task 5: real runs, results and the CI smoke eval

**Added after the first run (2026-11-22):** gpt-oss-120b scored 98% recall and 99% precision on the buggy side alone, because on small diffs a finding anywhere lands near the bug. So: a clean-fix control (`--control`) reviews each case's original fix too; a finding on the lines the fix wrote is a false alarm; rank by net recall (caught and fix left alone). Also a per-provider context cap (16 000 chars on Groq, which rejects a request over its 8K tokens a minute with a 413). Runs in Step 1 use `--control`; `smoke.json` names the provider, model, prompt, `control` and cases.

**Files:**
- Create: `backend/eval/cache/*.json`, `backend/eval/results/*.json`, `backend/eval/smoke.json`
- Modify: `README.md` (an "Evaluation" section with the table and how to run it), `.github/workflows/ci.yml`, `docs/design.md`, `.env.example`

- [ ] **Step 1:** With the owner's Groq key in `backend/.env`: run every case on `openai/gpt-oss-120b` and `openai/gpt-oss-20b` with the `default` prompt, then all three prompts on the better one. The free tier's 200K tokens a day per model fits about one full run per model per day; the cache lets a run stopped by the daily limit continue the next day. Commit the cache and results.
- [ ] **Step 2:** Pick the smoke set (5 cases, both languages) and record `results/smoke.json` from the cache. CI backend job: `npm run eval -- --smoke` after the tests.
- [ ] **Step 3:** README: results table, what the numbers mean (precision is a lower bound: an unmatched finding can still be a real problem), how to add a model. `docs/design.md`: the eval design and its limits (models may have seen these famous fixes in training; one run per pair at temperature 0, so small differences are noise; a reversed fix reads like an odd PR; Python and JavaScript only). Recommend the production model and prompt from the numbers; the owner sets the env.
- [ ] **Step 4: Commit** `ci: replay a smoke eval in ci` and `docs: eval results and how to run the benchmark`
