import type { Request, Response } from 'express';
import type { RepoAccess } from '../auth/repoAccess.js';
import type { User } from '../types.js';

/**
 * The `repo` query parameter, if the user can read it. Otherwise answers 404
 * (not 403, so the repository's existence isn't confirmed) and returns null.
 */
export async function readableRepo(repoAccess: RepoAccess, req: Request, res: Response): Promise<string | null> {
  const { repo } = req.query;
  if (typeof repo === 'string' && (await repoAccess.readableRepos(req.user as User)).includes(repo)) return repo;
  res.status(404).json({ error: 'not_found' });
  return null;
}
