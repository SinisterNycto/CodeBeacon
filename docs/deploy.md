# Deploying the revamp

The frontend runs on Vercel, the backend on Render and the database on Neon.
This moves them from the old version on `main` to the revamp. Do the steps in
order. Expect the bot to be offline between steps 2 and 5.

## Decide first

| Question | Recommended | Alternative |
| --- | --- | --- |
| Database | A new Neon project in a US region. Nothing old to migrate, and rolling back is easy. Old review history is left behind. | Keep the existing database and its history (step 3b). |
| Sign-in | Keep the Clerk development instance (100 users at most). | A Clerk production instance, which needs a domain you own: `*.vercel.app` will not do. |
| Sleeping backend | Ping it so it stays awake (step 8). | A paid Render instance, or accept lost webhooks after quiet spells. |

## 1. Push and let CI run

Push `revamp`. The draft pull request into `main` runs the backend, frontend
and Docker jobs. All three must pass.

## 2. Suspend the old backend

In Render, suspend the existing service. It deploys from `main`, so left
running it would try to run the new code with its old settings as soon as you
merge. It also shares the free instance hours with the new one.

## 3. Database

**3a. New (recommended).** Create a Neon project in a US West region and copy
its connection string. The backend applies the migrations on its first start.

**3b. Existing.** Make a Neon branch as a backup, then follow the one-off steps
in [`migrations.md`](migrations.md#one-off-moving-an-existing-database-onto-migrations)
before the new backend starts. This clears stored GitHub usernames (they return
at the next sign-in) and deletes reviews that only recorded a failure.

## 4. New backend on Render

Render cannot move a service between regions, and Gemini refused requests from
the old Singapore one ("User location is not supported"). Create a new web
service:

- Repository: this one. Branch: `revamp` for now.
- Region: Oregon (US West).
- Root directory: `backend`. Runtime: **Docker**. No build or start command;
  the image applies migrations and then starts.
- Health check path: `/healthz`.

Environment variables:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | from step 3 |
| `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET` | as on the old service |
| `CLERK_SECRET_KEY` | same Clerk instance as the frontend |
| `FRONTEND_ORIGIN` | `https://code-beacon.vercel.app` (no trailing slash) |
| `MODEL_PROVIDER` | `groq` |
| `REVIEW_PROMPT` | `focused` |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | both, so each covers for the other |
| `RESEND_API_KEY` | only if you want alert emails |

Do not set `PORT`; Render does. Optional settings are in
[`.env.example`](../.env.example).

Check: `https://<service>.onrender.com/healthz` answers `{"ok":true}`, and the
log says `backend listening; review worker started`.

## 5. Point the GitHub App at it

In the GitHub App's settings set the webhook URL to
`https://<service>.onrender.com/api/webhook`. The secret stays the same.
Optionally subscribe to *Pull request review thread*, so resolving a thread
counts at once.

## 6. Vercel variables

- Set `API_URL` to `https://<service>.onrender.com` (no trailing slash).
- Keep `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
- Delete anything that belongs to the backend: model API keys, the GitHub
  private key, the webhook secret, `DATABASE_URL`.

Variables take effect at the next deployment, which is step 7.

## 7. Merge

Mark the pull request ready and merge it. Vercel deploys the new frontend from
`main`. Then change the Render service's branch from `revamp` to `main`.

## 8. Keep it awake

A free Render service stops after 15 minutes without traffic and takes about a
minute to wake. GitHub waits 10 seconds and does not resend. Either:

- point an uptime monitor at `/healthz` every 10 minutes (one always-on service
  fits in the free monthly hours, with little to spare), or
- use a paid instance.

An awake backend runs its queue housekeeping every 15 minutes, which wakes
Neon. Watch Neon's compute usage during the first week.

## 9. Check the whole thing

1. The landing page shows the new design.
2. Sign in with GitHub. The dashboard loads and lists only your repositories.
3. Open a pull request with an obvious bug on a test repository: inline
   comments, a check run and one summary comment appear.
4. Push a fix: the same summary comment is edited.
5. Comment `@codebeacon review`: an 👀 reaction, then a full review.
6. React 👎 on a comment, close the pull request: the dashboard's acceptance
   rate changes.

When all of this works, delete the suspended service.

## Rolling back

Point the GitHub webhook back at the old service, resume it with auto-deploy
off, and use Vercel's instant rollback. With a new database (3a) the old one
was never touched. With the existing one (3b), restore the backup branch first.
