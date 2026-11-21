-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "installationId" INTEGER,
ADD COLUMN     "prAuthorId" INTEGER;

-- AlterTable
-- Rename instead of drop, then clear: typed-in usernames were never verified.
-- The real login is re-synced from the user's Clerk-linked GitHub account.
ALTER TABLE "User" RENAME COLUMN "githubUsername" TO "githubLogin";
ALTER TABLE "User" ALTER COLUMN "githubLogin" DROP NOT NULL;
UPDATE "User" SET "githubLogin" = NULL;
ALTER TABLE "User" ADD COLUMN     "githubId" INTEGER,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "alertEmail" DROP NOT NULL;

-- CreateTable
CREATE TABLE "RepoAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "repoName" TEXT NOT NULL,
    "canRead" BOOLEAN NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepoAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RepoAccess_userId_repoName_key" ON "RepoAccess"("userId", "repoName");

-- CreateIndex
CREATE INDEX "Review_repoName_createdAt_idx" ON "Review"("repoName", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_githubId_key" ON "User"("githubId");

-- AddForeignKey
ALTER TABLE "RepoAccess" ADD CONSTRAINT "RepoAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

