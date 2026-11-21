import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createFakeStore } from './testing/fakeStore.js';
import { request } from './testing/http.js';
import type { RequestHandler } from 'express';
import { silentLogger } from './testing/logger.js';

const rejectingWebhook: RequestHandler = (req, res) => {
  if (!req.rawBody) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  res.status(401).json({ error: 'invalid_signature' });
};

function makeApp() {
  return createApp({ logger: silentLogger, store: createFakeStore(), webhookHandler: rejectingWebhook });
}

test('healthz responds ok', async () => {
  const res = await request(makeApp(), 'GET', '/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

test('responses carry no CORS headers', async () => {
  const res = await request(makeApp(), 'GET', '/healthz');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('a 200 KB webhook payload reaches signature checking', async () => {
  const res = await request(makeApp(), 'POST', '/api/webhook', { body: { pad: 'x'.repeat(200_000) } });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'invalid_signature');
});

test('unhandled errors return a generic 500', async () => {
  const app = createApp({
    logger: silentLogger,
    store: createFakeStore(),
    webhookHandler: async () => { throw new Error('boom: secret detail'); },
  });
  const res = await request(app, 'POST', '/api/webhook', { body: {} });
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: 'internal_error' });
});

test('unknown routes return 404', async () => {
  const res = await request(makeApp(), 'GET', '/nope');
  assert.equal(res.status, 404);
});
