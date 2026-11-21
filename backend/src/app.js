const express = require('express');
require('express-async-errors');
const { rateLimit } = require('express-rate-limit');
const { requireSession } = require('./auth/session');

/**
 * Build the Express app from its dependencies. index.js passes real ones;
 * tests pass fakes. The browser never calls this server directly (Next.js
 * route handlers do), so it sends no CORS headers.
 *
 * deps: { store, webhookHandler, apiRouter?, verifySession?, rateLimitPerMinute? }
 * Every /api route except the webhook needs a verified Clerk session and is
 * rate limited per user (all traffic arrives from the Next.js server, so a
 * per-IP limit would throttle everyone together).
 */
function createApp({ webhookHandler, apiRouter, verifySession, rateLimitPerMinute = 120 }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // GitHub signs the exact bytes it sends, so keep them for HMAC checks.
  // pull_request payloads can exceed express's 100 KB default.
  app.use(express.json({
    limit: '5mb',
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.post('/api/webhook', webhookHandler);
  if (apiRouter) {
    if (!verifySession) throw new Error('createApp: apiRouter needs verifySession');
    const perUserLimit = rateLimit({
      windowMs: 60_000,
      limit: rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => req.clerkUserId,
      handler: (req, res) => res.status(429).json({ error: 'rate_limited' }),
    });
    app.use('/api', requireSession(verifySession), perUserLimit, apiRouter);
  }

  app.use((req, res) => res.status(404).json({ error: 'not_found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'payload_too_large' });
    console.error('Unhandled error:', err);
    return res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
