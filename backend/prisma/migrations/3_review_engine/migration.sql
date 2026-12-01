-- CreateEnum
CREATE TYPE "RunTrigger" AS ENUM ('push', 'comment');

-- DropIndex
DROP INDEX "Review_repoName_prNumber_commitSha_key";

-- DropIndex
DROP INDEX "ReviewRun_repoName_prNumber_commitSha_key";

-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "baseSha" TEXT;

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "fingerprint" TEXT;

-- AlterTable
ALTER TABLE "ReviewRun" ADD COLUMN     "baseSha" TEXT,
ADD COLUMN     "checkRunId" BIGINT,
ADD COLUMN     "trigger" "RunTrigger" NOT NULL DEFAULT 'push';

-- CreateTable
CREATE TABLE "PullRequest" (
    "id" TEXT NOT NULL,
    "repoName" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "summaryCommentId" BIGINT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PullRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PullRequest_repoName_prNumber_key" ON "PullRequest"("repoName", "prNumber");

-- CreateIndex
CREATE INDEX "Review_repoName_prNumber_commitSha_idx" ON "Review"("repoName", "prNumber", "commitSha");

-- CreateIndex
CREATE INDEX "ReviewRun_repoName_prNumber_commitSha_idx" ON "ReviewRun"("repoName", "prNumber", "commitSha");

