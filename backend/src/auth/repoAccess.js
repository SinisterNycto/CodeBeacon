const MAX_PARALLEL_CHECKS = 5;

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Decides which reviewed repositories a user may see, by asking GitHub
 * (through our app installation) whether the user can read each one.
 * Answers are cached in Postgres for ttlMs. If GitHub can't be reached,
 * a previous answer is reused; with no previous answer the repo stays hidden.
 */
function createRepoAccess({ store, github, ttlMs, now = Date.now }) {
  async function check(user, repo, cached) {
    const checkedAt = new Date(now());
    try {
      let { installationId } = repo;
      if (installationId === null) {
        installationId = await github.installationIdFor(repo.repoName);
        if (installationId === null) return false;
        await store.setInstallationForRepo(repo.repoName, installationId);
      }
      const canRead = await github.canRead(installationId, repo.repoName, user.githubLogin);
      await store.saveRepoAccess(user.id, repo.repoName, canRead, checkedAt);
      return canRead;
    } catch (error) {
      console.warn(`Repo access check failed for ${repo.repoName}:`, error.message);
      return cached ? cached.canRead : false;
    }
  }

  async function readableRepos(user) {
    const [repos, cachedRows] = await Promise.all([store.reviewedRepos(), store.getRepoAccess(user.id)]);
    const cache = new Map(cachedRows.map((row) => [row.repoName, row]));

    const allowed = await mapLimit(repos, MAX_PARALLEL_CHECKS, async (repo) => {
      const cached = cache.get(repo.repoName);
      const fresh = cached && now() - cached.checkedAt.getTime() < ttlMs;
      return fresh ? cached.canRead : check(user, repo, cached);
    });

    return repos.filter((repo, index) => allowed[index]).map((repo) => repo.repoName);
  }

  return { readableRepos };
}

module.exports = { createRepoAccess };
