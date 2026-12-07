### PR Review Agent
> An autonomous AI agent that reviews GitHub Pull Requests using Gemini or Groq-hosted gpt-oss. When a PR is opened, the agent analyzes the diff, posts inline code comments, and logs every review to a dashboard.

## 1. Features
* Automatically reviews new Pull Requests in your GitHub repository.
* Posts an overall summary as a PR comment.
* Posts specific, line-by-line inline code comments for bugs, security risks, bad practices, and performance issues.
* Live dashboard showing all historical reviews, categorized by severity (Critical, Warning, Suggestion).
* Auto-refreshing UI to see reviews as they come in.

## 2. Architecture
The application follows a robust 3-layer architecture. A Node.js backend acts as a GitHub App webhook receiver, securely processing payloads. It communicates with a model API (Gemini or Groq) to analyze the PR diff and stores the results in a PostgreSQL database via Prisma. Finally, a separate Next.js frontend dashboard fetches and visualizes these reviews in real-time.

## 3. Tech Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | Next.js 14 (App Router), TypeScript, Tailwind CSS |
| **Backend** | Node.js, Express, `express-async-errors` |
| **AI** | Google Gemini (`@google/genai`) or Groq (gpt-oss), chosen by `MODEL_PROVIDER` |
| **Database** | PostgreSQL, Prisma ORM |
| **GitHub Integration** | GitHub Apps API, Octokit (`@octokit/app`, `@octokit/rest`) |
| **Deployment** | Docker, Docker Compose, GitHub Actions |

## 4. Setup & Running locally

### Prerequisites
* Node.js v18+ (if running manually)
* Docker and Docker Compose (if running via Docker container)

### Steps
1. Clone the repository:
   ```bash
   git clone <repo-url>
   cd <repo-dir>
   ```

2. Set up environment variables:
   ```bash
   cp .env.example .env
   # Edit .env and fill in your Gemini or Groq API key, GitHub App credentials, etc.
   ```

3. Run the application:

**Option A: Using Docker (Recommended)**
   ```bash
   docker-compose up --build
   ```

**Option B: Running Manually (Without Docker)**
   Requires Node.js v18+ installed.
   ```bash
   # Terminal 1: Start Backend
   cd backend
   npm install
   npm run dev

   # Terminal 2: Start Frontend
   cd frontend
   npm install
   npm run dev
   ```

4. The backend will be available at `http://localhost:3001` and the frontend dashboard at `http://localhost:3000`. Set your GitHub App's webhook URL to `http://your-ngrok-url/api/webhook`.

## 5. How it works
1. **PR opened:** A developer opens a Pull Request on a repository where the GitHub App is installed.
2. **Webhook fires:** GitHub sends a `pull_request` event payload to the Node.js backend. The backend immediately responds with HTTP 200 to prevent timeouts.
3. **Model reviews:** The backend fetches the PR diff via Octokit and sends it to the model API, asking for a structured JSON code review.
4. **Comments posted + dashboard updated:** The backend uses Octokit to post the summary and inline comments back to the PR on GitHub, and then saves the review to the PostgreSQL database which updates the Next.js dashboard.

### Configure a repository
Add a `.codebeacon.yml` to the default branch to ignore paths, add review rules, set a severity threshold or turn inline comments off. See [`.codebeacon.example.yml`](.codebeacon.example.yml). Comment `@codebeacon review` on a pull request (with write access) to ask for a full review at any time. How the engine works is in [`docs/design.md`](docs/design.md).

### Feedback and cost
CodeBeacon reads the thumbs-up and thumbs-down reactions and the resolved state of its own inline comments, and turns them into an acceptance rate. It also records the tokens, latency and estimated list-price cost of every model call. Both are served by `GET /api/insights`, and each review in `GET /api/reviews` has its own `usage`. How it works is in [`docs/design.md`](docs/design.md).

Subscribing the GitHub App to the optional "Pull request review thread" event makes resolved state update as soon as a thread is resolved or reopened. Without it, resolved state is picked up at the next review or when the PR closes.

## 6. Evaluation
How often does the reviewer catch a real bug? The benchmark in [`backend/eval`](backend/eval/README.md) takes 50 real bug fixes from open-source Python and JavaScript projects (from the BugsInPy and BugsJS datasets), reverses each one into a pull request that puts the bug back, and checks whether the review points at the lines the fix changed (within 3 lines).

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

**Note:** since 2026-12-01 Google serves requests for `gemini-2.5-flash` with `gemini-3.5-flash-lite` ([deprecations](https://ai.google.dev/gemini-api/docs/deprecations)). The `gemini-2.5-flash` row was measured before that and cannot be reproduced live: the same id now returns the model in the `gemini-3.5-flash-lite` row.

*Recall*: share of the 50 bugs with at least one finding on the bug. *Clean fix flagged*: each case is also reviewed as its original, correct fix; this is the share of fixes that drew a finding on the lines the fix wrote, a false alarm. *Net recall*: share of cases where the bug was caught and the fix left alone, the number to compare models by. *Precision*: share of findings that are on the bug; it is a lower bound, because a finding that misses the planted bug can still be a real problem. *FP / case*: findings that miss, per case. The *warning+* columns count only `critical` and `warning` findings, what a repo with `severity_threshold: warning` sees. One run per row at temperature 0, so a difference of a case or two is noise; the models may also have seen these well-known fixes in training.

**What the numbers say**

- Recall alone is misleading. `gpt-oss-120b` with the default prompt found 49 of 50 bugs, but also flagged 40 of the 50 correct fixes.
- Asking for confident defects only (the `focused` prompt) cut its false alarms from 80% to 46% and lost 4 bugs.
- `gemini-3.5-flash-lite` is the quietest reviewer here: it flagged 8 of the 50 correct fixes, but caught only 29 bugs against 45 for `gpt-oss-120b` with the same prompt. Its net recall (48% against 52%) is two cases behind, which is within the noise.
- The old `gemini-2.5-flash` scored highest (68% net recall), but that model is no longer served under that id.
- Checking each finding with a second model call (`focused + verify`) took `gpt-oss-120b` from 52% to 62% net recall: false alarms fell from 23 to 15, but 5 real catches were lost with them. It costs about 50% more tokens.
- Letting that second check search the repository first did not help (60%, at about 3.4 times the tokens of no check). It dropped fewer correct fixes into false alarms and threw out more real bugs, so it is not used.
- No row is free of false alarms: the lowest still flagged 8 of the 50 correct fixes.

**What to run:** `MODEL_PROVIDER=groq` and `REVIEW_PROMPT=focused` with both keys set, and `REVIEW_FALLBACK_MODEL=gemini-3.5-flash-lite` as the fallback. It is the model the default fallback id (`gemini-2.5-flash`) already returns, so naming it changes no reviews today and keeps the logs and costs accurate. A review served by the fallback will raise fewer findings and miss more bugs than one from `gpt-oss-120b`. On the free tier it answered all 108 requests of its benchmark run without hitting a daily limit. A paid Gemini key is no reason to switch the primary: `gemini-3.5-flash-lite` did not beat `gpt-oss-120b`, and the default Gemini primary (`gemini-3.8-flash`) has not been measured.

**Second check (off by default):** `REVIEW_VERIFY=single` asks the model to confirm each finding before it is posted, and the summary comment says how many were dropped. It trades some real catches for fewer false alarms, and adds one model call per finding, which matters on free daily limits. If the check itself fails, the finding is posted.

Run it yourself with a Groq key in `backend/.env` (on the free tier a full row takes a day or more; the same command resumes where it stopped):

```bash
cd backend
npm run eval -- --model openai/gpt-oss-120b --prompt all --control
```

Every model answer is cached in `backend/eval/cache`, so rerunning a row is free and CI replays a five-case smoke eval with no key (`npm run eval -- --smoke`).

## 7. Future Improvements
* Implement RAG (Retrieval-Augmented Generation) for full repository context awareness beyond single-file diffs
* Integrate Slack webhooks for team-wide critical issue notifications
* Fine-tuned model on company-specific coding standards
* Redis job queue for handling high webhook volume without blocking

## 8. Known Limitations

**1. Third-Party AI Data Privacy**
For this portfolio project, the backend is integrated with the public Google Gemini API. In a true enterprise environment, sending proprietary corporate code to a public consumer LLM is a strict security violation. 
* *Enterprise Fix:* To deploy this for an enterprise, the public Gemini API endpoint would be swapped for a Zero-Retention Enterprise API (like Azure OpenAI or Google Cloud Vertex AI) or an on-premise open-source model (like Llama 3) to guarantee strict SOC2 and data privacy compliance.

**2. Email Delivery Sandbox**
The critical alert email system utilizes the Resend API. To comply with strict anti-spam laws, modern email providers require verified custom domains with configured DNS records (SPF, DKIM, DMARC) to send emails to arbitrary users. 
* *Enterprise Fix:* Because this project operates without a paid custom domain, the Resend API runs in "Sandbox Mode", strictly limiting outbound alerts to the verified developer email address. In a production environment, this limitation is resolved purely through DNS infrastructure configuration, requiring zero code changes.
