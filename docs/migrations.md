# Database migrations

Schema changes live in `backend/prisma/migrations` and are applied with
`npx prisma migrate deploy` (the backend Docker image does this on start).

## Local development

```bash
cd backend
npx prisma migrate dev      # apply migrations and regenerate the client
```

## One-off: moving an existing database onto migrations

Databases created before migrations existed (for example the Neon production
database) already have the tables from `0_init`, so Prisma must be told that
migration is applied instead of running it.

1. Make sure the database matches `0_init`. Older versions added `commitSha`
   at boot, so run this once (it is safe to repeat):

   ```sql
   ALTER TABLE "Review" ADD COLUMN IF NOT EXISTS "commitSha" TEXT;
   CREATE UNIQUE INDEX IF NOT EXISTS "Review_repoName_prNumber_commitSha_key"
     ON "Review" ("repoName", "prNumber", "commitSha");
   ```

2. Mark the baseline as applied, then apply everything after it:

   ```bash
   cd backend
   DATABASE_URL="<production url>" npx prisma migrate resolve --applied 0_init
   DATABASE_URL="<production url>" npx prisma migrate deploy
   ```

`1_security` clears every stored GitHub username, because they were typed in
and never verified. Users get their real login back the next time they open
the dashboard with a GitHub account linked in Clerk.

`2_review_runs` adds the `ReviewRun` table and deletes reviews whose summary is
the old failure placeholder ("AI Review failed due to an internal error or
parsing issue."). Those were failed model calls saved as reviews; their issues
are deleted with them.

`3_review_engine` adds the run trigger (`push` or `comment`), the base commit
of incremental reviews, the check run id, finding fingerprints and a
`PullRequest` table for the summary comment id. It also drops the unique
index on (repo, PR, commit) from `Review` and `ReviewRun`, because a requested
re-review may review a commit again; plain indexes replace them. Nothing is
deleted and existing rows get the defaults (`push`, nulls).

`4_feedback_cost` adds two tables. `ModelCall` holds one row per model request
(tokens, latency, outcome and estimated cost) and is deleted with its run.
`BotComment` holds one row per inline comment of ours, as GitHub last showed
it. Nothing is deleted. Reviews from before this migration have no recorded
calls, so their `usage` is null.

## The job queue's schema

pg-boss keeps its tables in its own `pgboss` schema, in the same database.
It creates and upgrades that schema itself on start, so it is not part of the
Prisma migrations. The database role needs permission to create a schema
(Neon's owner role has it). `prisma migrate diff` only looks at the `public`
schema, so the drift check in CI is unaffected.
