-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('queued', 'running', 'done', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "ReviewRun" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT,
    "installationId" INTEGER NOT NULL,
    "repoName" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "prTitle" TEXT NOT NULL,
    "prAuthor" TEXT NOT NULL,
    "prAuthorId" INTEGER,
    "commitSha" TEXT NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "reviewId" TEXT,

    CONSTRAINT "ReviewRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewRun_deliveryId_key" ON "ReviewRun"("deliveryId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewRun_reviewId_key" ON "ReviewRun"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewRun_installationId_queuedAt_idx" ON "ReviewRun"("installationId", "queuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewRun_repoName_prNumber_commitSha_key" ON "ReviewRun"("repoName", "prNumber", "commitSha");

-- AddForeignKey
ALTER TABLE "ReviewRun" ADD CONSTRAINT "ReviewRun_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Before review runs existed, a failed model call was saved (and posted) as a
-- review with this placeholder summary. Those are failures, not reviews.
DELETE FROM "Review" WHERE "summary" = 'AI Review failed due to an internal error or parsing issue.';
