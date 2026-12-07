import type { FeedbackTarget, Github, OctokitLike, Store } from '../types.js';

export interface SyncDeps {
  github: Pick<Github, 'getOctokit' | 'listFindingComments'>;
  store: Pick<Store, 'earlierFindings' | 'saveBotComments'>;
  now?: () => Date;
}

/**
 * Read back the reactions and resolved state of our inline comments on one PR.
 * Returns how many comments are stored, or null, without asking GitHub, when we
 * never reported a finding there. A GitHub error throws before anything is saved.
 */
export async function syncFeedback(
  { github, store, now = () => new Date() }: SyncDeps,
  { installationId, repoName, prNumber }: FeedbackTarget,
  octokit?: OctokitLike,
): Promise<number | null> {
  if ((await store.earlierFindings(repoName, prNumber)).length === 0) return null;
  const [owner, repo] = repoName.split('/');
  const client = octokit ?? await github.getOctokit(installationId);
  const comments = await github.listFindingComments(client, owner, repo, prNumber);
  await store.saveBotComments(repoName, prNumber, comments, now());
  return comments.length;
}
