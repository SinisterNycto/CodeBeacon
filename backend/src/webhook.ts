import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Config } from './config.js';
import type { Github, Mailer, ReviewResult, Reviewer, Store } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const REVIEWED_ACTIONS = new Set(['opened', 'synchronize']);

export interface ReviewJob {
  installationId: number;
  owner: string;
  repoName: string;
  prNumber: number;
  prTitle: string;
  prAuthor: string;
  prAuthorId: number | null;
  commitSha: string;
}

/**
 * GitHub signs the raw request body with the webhook secret (HMAC-SHA256).
 */
export function verifySignature(rawBody: Buffer | string | undefined, signature: unknown, secret: string): boolean {
  if (!rawBody || typeof signature !== 'string' || !secret) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function alertEmail({ owner, repoName, prNumber, prAuthor }: ReviewJob, review: ReviewResult, hasCritical: boolean) {
  const repo = `${owner}/${repoName}`;
  const subject = `CodeBeacon alert: PR #${prNumber} in ${repo}`;
  const text = [
    'A recent pull request needs attention.',
    '',
    `Repository: ${repo}`,
    `PR number: ${prNumber}`,
    `Author: ${prAuthor}`,
    `Verdict: ${review.verdict}`,
    `Critical issues found: ${hasCritical ? 'yes' : 'no'}`,
    `Summary: ${review.summary}`,
  ].join('\n');
  const html = `
    <h2>Pull request alert</h2>
    <p>A recent pull request needs attention.</p>
    <ul>
      <li><b>Repository:</b> ${escapeHtml(repo)}</li>
      <li><b>PR number:</b> #${escapeHtml(prNumber)}</li>
      <li><b>Author:</b> ${escapeHtml(prAuthor)}</li>
      <li><b>Verdict:</b> ${escapeHtml(review.verdict)}</li>
      <li><b>Critical issues found:</b> ${hasCritical ? 'yes' : 'no'}</li>
    </ul>
    <p><b>Summary:</b> ${escapeHtml(review.summary)}</p>
  `;
  return { subject, text, html };
}

export interface ReviewDeps {
  config: Pick<Config, 'githubWebhookSecret' | 'maxReviewsPerInstallationPerDay'>;
  store: Store;
  github: Pick<Github, 'getOctokit' | 'getPRFiles' | 'postReviewComments'>;
  reviewer: Reviewer;
  mailer: Mailer;
  now?: () => number;
}

/**
 * Review one pull request commit: fetch the diff, ask the model, post the
 * result to GitHub, save it, and email the author if they opted in.
 */
export function createReviewProcessor({ config, store, github, reviewer, mailer, now = Date.now }: ReviewDeps) {
  return async function processReview(job: ReviewJob): Promise<void> {
    const { installationId, owner, repoName, prNumber, prTitle, prAuthor, prAuthorId, commitSha } = job;
    const repoFullName = `${owner}/${repoName}`;
    console.log(`Starting review for ${repoFullName}#${prNumber} @ ${commitSha}`);

    try {
      if (await store.findReview({ repoName: repoFullName, prNumber, commitSha })) {
        console.log(`Review already stored for ${repoFullName}#${prNumber} @ ${commitSha}. Skipping.`);
        return;
      }

      // Every review spends our model quota, so one installation can't use it all.
      const used = await store.countReviewsSince(installationId, new Date(now() - DAY_MS));
      if (used >= config.maxReviewsPerInstallationPerDay) {
        console.warn(`Installation ${installationId} reached its daily limit of ${config.maxReviewsPerInstallationPerDay} reviews. Skipping ${repoFullName}#${prNumber}.`);
        return;
      }

      const octokit = await github.getOctokit(installationId);
      const { text: diff, lineMap } = await github.getPRFiles(octokit, owner, repoName, prNumber);
      if (!diff.trim()) {
        console.log(`No diff found for ${repoFullName}#${prNumber}. Skipping review.`);
        return;
      }

      const review = await reviewer.reviewPRDiff(diff);
      await github.postReviewComments(octokit, owner, repoName, prNumber, commitSha, review, lineMap);

      const issues = Array.isArray(review.issues) ? review.issues : [];
      try {
        const saved = await store.createReview({
          repoName: repoFullName,
          prNumber,
          prTitle,
          prAuthor,
          prAuthorId: prAuthorId ?? null,
          installationId,
          verdict: review.verdict,
          summary: review.summary,
          commitSha,
          issues: issues.map((issue) => ({
            file: issue.file || 'unknown',
            line: issue.line || 0,
            severity: issue.severity || 'suggestion',
            message: issue.message || 'No message provided',
          })),
        });
        console.log(`Review saved with id ${saved.id}`);
      } catch (error) {
        if ((error as { code?: string })?.code === 'P2002') {
          console.log(`Review already saved for ${repoFullName}#${prNumber} @ ${commitSha}.`);
          return;
        }
        throw error;
      }

      const hasCritical = issues.some((issue) => String(issue.severity).toLowerCase() === 'critical');
      if (review.verdict !== 'REQUEST_CHANGES' && !hasCritical) return;

      // Only the PR author, matched by GitHub's numeric id (stable across
      // renames), and only if they set an alert email.
      const recipients = prAuthorId ? await store.alertRecipients(prAuthorId) : [];
      const { subject, text, html } = alertEmail(job, review, hasCritical);
      await Promise.all(recipients.map((to) => mailer.sendAlertEmail(subject, text, html, to)));
    } catch (error) {
      console.error(`Review failed for ${repoFullName}#${prNumber}:`, error);
    }
  };
}

/**
 * Express handler for GitHub webhooks. It answers quickly and reviews in the
 * background, because GitHub gives up on deliveries after 10 seconds.
 * `processReview` can be injected in tests.
 */
export function createWebhookHandler(
  deps: Partial<ReviewDeps> & Pick<ReviewDeps, 'config'> & { processReview?: (job: ReviewJob) => Promise<void> },
): RequestHandler {
  const processReview = deps.processReview ?? createReviewProcessor(deps as ReviewDeps);

  return function handleWebhook(req, res) {
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'unsupported_media_type' });
      return;
    }
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), deps.config.githubWebhookSecret)) {
      console.warn('Webhook signature verification failed.');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }

    const event = req.get('x-github-event');
    const { action, pull_request: pr, repository: repo, installation } = req.body ?? {};
    if (event !== 'pull_request' || !REVIEWED_ACTIONS.has(action)) {
      res.status(200).json({ status: 'ignored' });
      return;
    }
    if (!installation?.id || !pr || !repo) {
      res.status(400).json({ error: 'missing_installation' });
      return;
    }

    res.status(200).json({ status: 'queued' });
    processReview({
      installationId: installation.id,
      owner: repo.owner.login,
      repoName: repo.name,
      prNumber: pr.number,
      prTitle: pr.title,
      prAuthor: pr.user.login,
      prAuthorId: pr.user.id,
      commitSha: pr.head.sha,
    }).catch((error) => console.error('Error processing review:', error));
  };
}
