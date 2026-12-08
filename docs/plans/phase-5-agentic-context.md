# Agentic context implementation plan

**Goal:** Cut false alarms without losing bugs. The recommended setup (gpt-oss-120b, `focused`) catches 45 of 50 benchmark bugs but also flags 23 of the 50 correct fixes, so net recall is 52%. Each finding is now checked by a verifier that can read more of the repository before it is posted: it calls `read_file`, `search_code` and `find_references` in a bounded loop, then confirms or rejects the claim. It is kept only if it beats the recorded numbers; only then is it called an agent.

**Design decision (owner, 2026-12-01):** the loop verifies findings; the first-pass reviewer is unchanged. Missed bugs are rare (5 of 50), false alarms are not, and the first pass is already recorded, so the eval only pays for verification. The rejected alternative, giving the first-pass reviewer the tools, costs about twice the tokens and its history does not fit Groq's 8K tokens a minute.

**Architecture:** `reviewFiles` keeps its shape and gains an optional `verify` step that runs after the severity and repeat filters. The verifier (`src/review/verify.ts`) is a loop over the existing `ModelProvider.generate`: each turn the model returns one JSON action (a tool call or a verdict) under a strict schema, and the transcript so far is sent again. No provider changes and no vendor tool-calling API, so Groq, Gemini and the response cache work as they are. Tools run against a `RepoSnapshot` (list files, read a file) at the head commit. The eval's snapshot is the upstream repository at the buggy commit, downloaded once into `backend/eval/repos/` (not committed), with the case's own files laid over it.

**Tech Stack:** as before. No new dependencies: tarballs are unpacked with the system `tar`.

**Spec:** `docs/roadmap.md`, "Phase 5: agentic context".

## Global Constraints

- Commit messages are lower case, one commit per finished task.
- No network in `npm test`; the verifier is tested with a scripted provider and an in-memory snapshot.
- Bounded: at most 4 model turns per finding (the last must be a verdict), one tool result at most 4 000 characters, one request at most 18 000 characters (about 5K tokens).
- Fails open: a turn budget used up, unreadable output or a tool that finds nothing keeps the finding. Rate limits and outages still go to the queue.
- Tool output is repository content: it goes inside `<untrusted_diff>` like the diff.
- Tools are read-only, take no shell or regular expression from the model, and reach only paths in the snapshot's file list.
- Tool results are deterministic (sorted), or the response cache cannot replay them.
- Without `--verify` the eval sends exactly the same requests as before.

## Decision rule (fixed before measuring)

Three runs on the same 50 cases, gpt-oss-120b, `focused`, clean-fix control:

| Run | Net recall |
| --- | --- |
| first pass only (recorded) | 52% (26/50) |
| verify with no tools (one call per finding) | measured |
| verify with tools | measured |

- Keep the agent if verify-with-tools beats **both** other runs by at least 3 cases of net recall.
- If only the no-tools verifier improves on the first pass by at least 3 cases, ship that and do not call it an agent.
- Otherwise remove the verification step from production code and record the result.

Three cases is the smallest step taken as more than run-to-run noise. The verifier prompt is written once, with at most one revision after reading failures; any revision is reported, because it is tuned on the benchmark itself.

**Changes after the first live trials (2026-12-01), before the full tools run:**
- Mechanism fix: asked to pick `read_file` or `search_code`, gpt-oss tried a native function call and Groq answered 400 `tool_use_failed`. The actions are now `need_file`, `need_search` and `need_references`, and that error counts as unreadable output.
- The one prompt revision: with the choice left open the model gave verdicts from the diff and never looked anything up, so the tools run would have measured nothing. The first turn must now be a lookup. This was decided from whether tools were used, on a handful of cases, not from scores.

**Changes after 16 cases of the tools run (2026-12-03), restarting it:**
- Mechanism fix: 39 of the 101 verifier calls were unreadable (none of 90 in the no-tools run), and an unreadable answer keeps the finding, so the run was measuring a broken verifier. Two causes, both seen in Groq's error bodies: gpt-oss left `reason` out of lookup requests and the strict schema check rejected the whole answer; and on later turns it sometimes wrote its JSON at the end of its reasoning and left the content empty. The verifier now sends no response format (`strict: false`), its own parser checks the action and defaults the other fields, and an empty content takes a JSON object that ends the reasoning. A trial gave 0 unreadable answers in 14 calls. The prompt is unchanged.
- The verifier requests changed, so every tools-run answer is asked again; the first pass still replays from cache. The 16 earlier cases' answers are kept in the cache history but no longer read; prune unread cache files once the run finishes.

## Results and decision

| Run (50 cases) | Bugs caught | Correct fixes flagged | Net recall | Tokens in / out |
| --- | --- | --- | --- | --- |
| first pass only | 45 | 23 | 26 | 218k / 91k |
| verify with no tools | 40 | 15 | 31 | 336k / 131k |
| verify with tools | 35 | 10 | 30 | 823k / 226k |

Tools needed at least 34 and got 30, so the agent is not kept. The no-tools check beats the first pass by 5 cases, so it ships as `REVIEW_VERIFY=single` (off by default) and is not called an agent.

Rejected real bugs: 13 with no tools, 18 with tools. With tools, at least 5 of the 18 (and 5 rejections on the correct-fix side) gave a reason that agrees with the claim; flipping all of them gives 28, so the decision does not depend on it. Surviving false alarms are the remaining weakness in every run.

## Review Focus

- A model that never gives a verdict must not loop or silently drop the finding. (Task 2 test)
- A path such as `../../.env` or an absolute path is refused: only listed files can be read. (Task 1 test)
- A finding for a file the snapshot lacks is kept, not rejected. (Task 2 test)
- The control side must read the fixed file, not the buggy one, from the snapshot. (Task 3 test)
- A quota hit in the middle of a case's verification stops the run without saving a half-verified case. (Task 4 test)

---

### Task 1: repository snapshot and tools

**Files:** create `backend/src/review/tools.ts`, `tools.test.ts`.

**Interfaces:**
- `RepoSnapshot = { listFiles(): Promise<string[]>; readFile(path): Promise<string | null> }`; `memorySnapshot(files)`, `overlaySnapshot(base, files)`.
- `runTool(snapshot, call) -> Promise<string>`: `read_file(path, startLine)` returns numbered lines from `startLine`; `search_code(query)` literal, case-sensitive substring matches as `path:line: text`; `find_references(symbol)` whole-identifier matches. Results capped; errors (unknown file, empty query) are returned as text for the model, not thrown.

- [ ] Failing tests, implement, commit `feat: bounded read and search tools over a repository snapshot`

### Task 2: finding verifier

**Files:** create `backend/src/review/verify.ts`, `verify.test.ts`.

**Interfaces:**
- `createVerifier({ model, tools }, { provider, logger }) -> { verify(input): Promise<Verdict> }` where `input = { filename, line, severity, message, numberedPatch, context, snapshot }` and `Verdict = { keep: boolean; reason: string; turns: number; toolCalls: number }`.
- Action schema: `{ action: 'read_file' | 'search_code' | 'find_references' | 'confirm' | 'reject', argument: string, start_line: integer, reason: string }`, closed object, all required. With `tools: false`, the action enum is `confirm | reject` and there is one turn.

- [ ] Failing tests (confirm, reject, tool then verdict, budget used up, unreadable output, no-tools mode, untrusted wrapping, rate limit passes through), implement, commit `feat: verify each finding with a bounded tool loop`

### Task 3: engine hook and eval snapshots

**Files:** modify `backend/src/review/engine.ts` and test; create `backend/src/eval/repos.ts`, `repos.test.ts`, `fetchRepos.ts`; modify `.gitignore`, `backend/.dockerignore`, `backend/package.json`.

**Interfaces:**
- `reviewFiles` takes `verify?: (finding, file) => Promise<boolean>`; the result gains `rejected`.
- `npm run eval:repos` downloads `https://codeload.github.com/<owner>/<repo>/tar.gz/<buggyRef>` for every case into `backend/eval/repos/<case id>/`, skipping ones already there. `dirSnapshot(dir)` reads it.
- The ref is BugsInPy's `buggy_commit_id` or the BugsJS tag `Bug-N`, looked up at download time, so the case files don't change.

- [ ] Failing tests, implement, commit `feat: eval repository snapshots and a verify step in the engine`

### Task 4: eval option and report

**Files:** modify `backend/src/eval/run.ts`, `cli.ts`, `report.ts`, `score.ts` and tests; `backend/eval/README.md`.

**Interfaces:**
- `npm run eval -- ... --verify tools|no-tools`. Result files `<model>__<prompt>__verify-<mode>.json`; the table's prompt column reads `focused + agent` or `focused + verify`. Each case records rejected findings with their reasons.

- [ ] Failing tests, implement, commit `feat: measure finding verification in the eval`

### Task 5: measure and decide

- [ ] Run the no-tools and tools evals, resuming daily within Groq's limits (about 1M tokens, 4 to 6 days). Commit results and cached answers.
- [ ] Read the rejected hits and the surviving false alarms; record the decision against the rule above.

### Task 6: ship or remove

- If kept: a GitHub snapshot (the head tarball, size-capped, held for the run), the worker passes `verify`, `REVIEW_VERIFY=agent|single|off` (default `off`), the summary comment says how many findings were dropped, one real run on `SinisterNycto/pr-test` with the owner's OK.
- If not: delete the engine hook and verifier from the production path, keep the numbers.
- Either way: `docs/design.md`, README table, `docs/roadmap.md`.
