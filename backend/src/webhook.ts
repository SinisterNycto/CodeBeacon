import crypto from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { Config } from './config.js';
import type { ReviewQueue } from './queue/reviewQueue.js';
import type { Github, RunInput } from './types.js';

const PR_ACTIONS = new Set(['opened', 'synchronize', 'ready_for_review']);
const THREAD_ACTIONS = new Set(['resolved', 'unresolved']);
// Only people who can push may spend the review budget on demand.
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export type ReviewQueueLike = Pick<ReviewQueue, 'enqueue' | 'enqueueFeedback'>;
export type WebhookGithub = Pick<Github, 'getOctokit' | 'getPullRequest' | 'addReaction'>;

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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "@codebeacon-by-swastik review" as words: not inside an email or a longer name. */
export function asksForReview(body: unknown, mention: string): boolean {
  if (typeof body !== 'string') return false;
  return new RegExp(`(^|\\s)${escapeRegExp(mention)}\\s+review\\b`, 'i').test(body);
}

const ignored = (res: Response, reason?: string) => {
  res.status(200).json(reason ? { status: 'ignored', reason } : { status: 'ignored' });
};

/**
 * Express handler for GitHub webhooks. It only verifies and enqueues: the
 * run row and its job are committed before GitHub gets a 202, and a worker
 * does the review. If enqueueing fails GitHub gets a 500 and can redeliver;
 * a redelivery of something already queued is answered as a duplicate.
 *
 * Reviews start on PR opened, synchronize and ready_for_review (never for a
 * draft), or when someone with write access comments "@codebeacon-by-swastik review".
 * A closed PR, or a review thread resolved or reopened, queues a feedback sync.
 */
export function createWebhookHandler(
  { config, queue, github }:
  { config: Pick<Config, 'githubWebhookSecret' | 'botMention'>; queue: ReviewQueueLike; github: WebhookGithub },
): RequestHandler {
  async function admit(req: Request, res: Response, input: RunInput) {
    // Errors reach the app's error handler, which answers 500.
    const { outcome, runId } = await queue.enqueue(input);
    req.log.info({ outcome, runId, trigger: input.trigger }, 'webhook handled');
    res.status(202).json({ status: outcome, runId });
    return outcome;
  }

  return async function handleWebhook(req, res) {
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'unsupported_media_type' });
      return;
    }
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), config.githubWebhookSecret)) {
      req.log.warn('webhook signature verification failed');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }

    const event = req.get('x-github-event');
    const body = req.body ?? {};
    const { action, repository: repo, installation } = body;

    const closed = event === 'pull_request' && action === 'closed';
    if (closed || (event === 'pull_request_review_thread' && THREAD_ACTIONS.has(action))) {
      if (!installation?.id || !body.pull_request || !repo) {
        res.status(400).json({ error: 'missing_installation' });
        return;
      }
      const target = { installationId: installation.id, repoName: `${repo.owner.login}/${repo.name}`, prNumber: body.pull_request.number };
      await queue.enqueueFeedback(target);
      req.log.info({ repo: target.repoName, pr: target.prNumber }, 'feedback sync queued');
      res.status(202).json({ status: 'queued' });
      return;
    }

    if (event === 'pull_request') {
      const pr = body.pull_request;
      if (!PR_ACTIONS.has(action)) return ignored(res);
      if (pr?.draft) return ignored(res, 'draft');
      if (!installation?.id || !pr || !repo) {
        res.status(400).json({ error: 'missing_installation' });
        return;
      }
      const deliveryId = req.get('x-github-delivery');
      if (!deliveryId) {
        res.status(400).json({ error: 'missing_delivery_id' });
        return;
      }
      await admit(req, res, {
        deliveryId,
        installationId: installation.id,
        repoName: `${repo.owner.login}/${repo.name}`,
        prNumber: pr.number,
        prTitle: pr.title,
        prAuthor: pr.user.login,
        prAuthorId: pr.user.id ?? null,
        commitSha: pr.head.sha,
        trigger: 'push',
      });
      return;
    }

    if (event === 'issue_comment') {
      const { issue, comment } = body;
      if (action !== 'created' || !issue?.pull_request || !comment) return ignored(res);
      if (comment.user?.type === 'Bot' || !TRUSTED_ASSOCIATIONS.has(comment.author_association)) return ignored(res);
      if (!asksForReview(comment.body, config.botMention)) return ignored(res);
      if (!installation?.id || !repo) {
        res.status(400).json({ error: 'missing_installation' });
        return;
      }
      const deliveryId = req.get('x-github-delivery');
      if (!deliveryId) {
        res.status(400).json({ error: 'missing_delivery_id' });
        return;
      }

      // The comment payload has no head commit; one API call gets it.
      const owner = repo.owner.login;
      const octokit = await github.getOctokit(installation.id);
      const pr = await github.getPullRequest(octokit, owner, repo.name, issue.number);
      if (pr.state !== 'open') return ignored(res, 'pr_closed');

      const outcome = await admit(req, res, {
        deliveryId,
        installationId: installation.id,
        repoName: `${owner}/${repo.name}`,
        prNumber: pr.number,
        prTitle: pr.title,
        prAuthor: pr.author,
        prAuthorId: pr.authorId,
        commitSha: pr.headSha,
        trigger: 'comment',
      });
      if (outcome === 'queued') {
        // Acknowledge on the comment; the review itself follows shortly.
        github.addReaction(octokit, owner, repo.name, comment.id, 'eyes').catch((err) => {
          req.log.warn({ err }, 'could not react to the review request');
        });
      }
      return;
    }

    ignored(res);
  };
}
