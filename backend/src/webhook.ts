import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Config } from './config.js';
import type { ReviewQueue } from './queue/reviewQueue.js';

const REVIEWED_ACTIONS = new Set(['opened', 'synchronize']);

export type ReviewQueueLike = Pick<ReviewQueue, 'enqueue'>;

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

/**
 * Express handler for GitHub webhooks. It only verifies and enqueues: the
 * run row and its job are committed before GitHub gets a 202, and a worker
 * does the review. If enqueueing fails GitHub gets a 500 and can redeliver;
 * a redelivery of something already queued is answered as a duplicate.
 */
export function createWebhookHandler(
  { config, queue }: { config: Pick<Config, 'githubWebhookSecret'>; queue: ReviewQueueLike },
): RequestHandler {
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
    const { action, pull_request: pr, repository: repo, installation } = req.body ?? {};
    if (event !== 'pull_request' || !REVIEWED_ACTIONS.has(action)) {
      res.status(200).json({ status: 'ignored' });
      return;
    }
    if (!installation?.id || !pr || !repo) {
      res.status(400).json({ error: 'missing_installation' });
      return;
    }
    const deliveryId = req.get('x-github-delivery');
    if (!deliveryId) {
      res.status(400).json({ error: 'missing_delivery_id' });
      return;
    }

    // Errors reach the app's error handler, which answers 500.
    const { outcome, runId } = await queue.enqueue({
      deliveryId,
      installationId: installation.id,
      repoName: `${repo.owner.login}/${repo.name}`,
      prNumber: pr.number,
      prTitle: pr.title,
      prAuthor: pr.user.login,
      prAuthorId: pr.user.id ?? null,
      commitSha: pr.head.sha,
    });
    req.log.info({ outcome, runId }, 'webhook handled');
    res.status(202).json({ status: outcome, runId });
  };
}
