import type { Logger } from '../logger.js';
import type { Github, RepoAccessRow, Store, User } from '../types.js';

const MAX_PARALLEL_CHECKS = 5;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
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

export interface RepoAccess {
  readableRepos(user: Pick<User, 'id' | 'githubLogin'>): Promise<string[]>;
}

/**
 * Decides which reviewed repositories a user may see, by asking GitHub
 * (through our app installation) whether the user can read each one.
 * Answers are cached in Postgres for ttlMs. If GitHub can't be reached,
 * a previous answer is reused; with no previous answer the repo stays hidden.
 */
export function createRepoAccess(
  { store, github, ttlMs, logger, now = Date.now }:
  { store: Store; github: Pick<Github, 'canRead' | 'installationIdFor'>; ttlMs: number; logger: Logger; now?: () => number },
): RepoAccess {
  async function check(
    user: Pick<User, 'id' | 'githubLogin'>,
    repo: { repoName: string; installationId: number | null },
    cached: RepoAccessRow | undefined,
  ): Promise<boolean> {
    const checkedAt = new Date(now());
    try {
      let { installationId } = repo;
      if (installationId === null) {
        installationId = await github.installationIdFor(repo.repoName);
        if (installationId === null) {
          // The app isn't installed there (any more). That is an answer, not
          // an outage, so cache it like any other denial.
          await store.saveRepoAccess(user.id, repo.repoName, false, checkedAt);
          return false;
        }
        await store.setInstallationForRepo(repo.repoName, installationId);
      }
      const canRead = await github.canRead(installationId, repo.repoName, user.githubLogin ?? '');
      await store.saveRepoAccess(user.id, repo.repoName, canRead, checkedAt);
      return canRead;
    } catch (error) {
      logger.warn({ err: error, repo: repo.repoName }, 'repo access check failed');
      return cached ? cached.canRead : false;
    }
  }

  async function readableRepos(user: Pick<User, 'id' | 'githubLogin'>): Promise<string[]> {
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
