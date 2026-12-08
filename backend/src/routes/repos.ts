import express, { type Router } from 'express';
import type { RepoAccess } from '../auth/repoAccess.js';
import type { Logger } from '../logger.js';
import { CONFIG_PATH, parseRepoConfig } from '../review/repoConfig.js';
import type { Github, Store, User } from '../types.js';
import { readableRepo } from './readableRepo.js';

export type ConfigGithub = Pick<Github, 'getOctokit' | 'getRepoConfigText'>;

/** Repositories, their pull requests and their review settings. */
export function createReposRouter(
  { store, repoAccess, github, logger }: { store: Store; repoAccess: RepoAccess; github: ConfigGithub; logger: Logger },
): Router {
  const router = express.Router();

  router.get('/repos', async (req, res) => {
    res.json(await store.repoActivity(await repoAccess.readableRepos(req.user as User)));
  });

  router.get('/pulls', async (req, res) => {
    const repo = await readableRepo(repoAccess, req, res);
    if (repo === null) return;
    res.json(await store.listPulls(repo));
  });

  // Read from the default branch. A review reads the file from the pull
  // request's base commit, which is usually the same.
  router.get('/config', async (req, res) => {
    const repoName = await readableRepo(repoAccess, req, res);
    if (repoName === null) return;
    try {
      const installationId = (await store.reviewedRepos()).find((r) => r.repoName === repoName)?.installationId;
      if (installationId == null) throw new Error('no installation for repository');
      const [owner, repo] = repoName.split('/');
      const text = await github.getRepoConfigText(await github.getOctokit(installationId), owner, repo, 'HEAD');
      res.json({ found: text !== null, path: CONFIG_PATH, ...parseRepoConfig(text) });
    } catch (error) {
      logger.warn({ err: error, repo: repoName }, 'could not read the repository config');
      res.status(502).json({ error: 'config_unavailable' });
    }
  });

  return router;
}
