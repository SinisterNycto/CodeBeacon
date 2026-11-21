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
