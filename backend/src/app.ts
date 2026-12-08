import express, { type ErrorRequestHandler, type Express, type RequestHandler, type Router } from 'express';
import 'express-async-errors';
import { rateLimit } from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import { requestId, type Logger } from './logger.js';
import { requireSession, type SessionVerifier } from './auth/session.js';
import type { Store } from './types.js';

export interface AppDeps {
  logger: Logger;
  store?: Store;
  webhookHandler: RequestHandler;
  apiRouter?: Router;
  verifySession?: SessionVerifier;
  rateLimitPerMinute?: number;
}

/**
 * Build the Express app from its dependencies. index.ts passes real ones;
 * tests pass fakes. The browser never calls this server directly (Next.js
 * route handlers do), so it sends no CORS headers.
 *
 * Every /api route except the webhook needs a verified Clerk session and is
 * rate limited per user (all traffic arrives from the Next.js server, so a
 * per-IP limit would throttle everyone together). The limiter keeps counts in
 * memory, which is fine while the backend runs as a single instance.
 */
export function createApp({ logger, webhookHandler, apiRouter, verifySession, rateLimitPerMinute = 120 }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // One log line per request, and req.log for handlers, all tagged with the
  // request id (the GitHub delivery id for webhooks).
  app.use(pinoHttp({
    logger,
    genReqId: (req, res) => {
      const id = requestId(req);
      res.setHeader('x-request-id', id);
      return id;
    },
    autoLogging: { ignore: (req) => req.url === '/healthz' },
    customLogLevel: (req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
  }));

  // GitHub signs the exact bytes it sends, so keep them for HMAC checks.
  // pull_request payloads can exceed express's 100 KB default.
  app.use(express.json({
    limit: '5mb',
    verify: (req, res, buf) => {
      (req as express.Request).rawBody = buf;
    },
  }));

  app.get('/healthz', (req, res) => {
    res.json({ ok: true });
  });
  app.post('/api/webhook', webhookHandler);
  if (apiRouter) {
    if (!verifySession) throw new Error('createApp: apiRouter needs verifySession');
    const perUserLimit = rateLimit({
      windowMs: 60_000,
      limit: rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => req.clerkUserId as string,
      handler: (req, res) => {
        res.status(429).json({ error: 'rate_limited' });
      },
    });
    app.use('/api', requireSession(verifySession), perUserLimit, apiRouter);
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    void next;
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    req.log.error({ err }, 'unhandled error');
    res.status(500).json({ error: 'internal_error' });
  };
  app.use(onError);

  return app;
}
