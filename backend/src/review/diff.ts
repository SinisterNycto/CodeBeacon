import type { Logger } from '../logger.js';
import type { Github, Issue, Review } from '../types.js';

export interface ReviewDiff {
  /** False when GitHub can no longer show what was reviewed. */
  available: boolean;
  files: Array<{ filename: string; patch: string | null }>;
}

export type DiffGithub = Pick<Github, 'getOctokit' | 'getPullRequest' | 'compareCommits'>;

type Reviewed = Pick<Review, 'repoName' | 'prNumber' | 'installationId' | 'commitSha' | 'baseSha'> & {
  issues: Array<Pick<Issue, 'file'>>;
};

/**
 * The changes a review was made on, for the files that have findings. Fetched
 * from GitHub each time: no source code is stored here.
 */
export async function reviewDiff({ github, logger }: { github: DiffGithub; logger: Logger }, review: Reviewed): Promise<ReviewDiff> {
  const filenames = [...new Set(review.issues.map((issue) => issue.file))];
  if (filenames.length === 0) return { available: true, files: [] };
  const unavailable: ReviewDiff = { available: false, files: [] };
  const { installationId, commitSha, repoName, prNumber } = review;
  if (installationId === null || commitSha === null) return unavailable;

  try {
    const [owner, repo] = repoName.split('/');
    const octokit = await github.getOctokit(installationId);
    const base = review.baseSha ?? (await github.getPullRequest(octokit, owner, repo, prNumber)).baseSha;
    const comparison = await github.compareCommits(octokit, owner, repo, base, commitSha);
    if (!comparison) return unavailable;
    const patches = new Map(comparison.files.map((file) => [file.filename, file.patch ?? null]));
    return { available: true, files: filenames.map((filename) => ({ filename, patch: patches.get(filename) ?? null })) };
  } catch (error) {
    logger.warn({ err: error, repo: repoName, pr: prNumber }, 'could not read the reviewed diff');
    return unavailable;
  }
}
