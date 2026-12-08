import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createApp } from '../app.js';
import { createFakeStore } from '../testing/fakeStore.js';
import { request } from '../testing/http.js';
import { createSessionVerifier } from './session.js';
import { silentLogger } from '../testing/logger.js';

const verifySession = async (token: string) => (token === 'good' ? 'user_1' : token === 'other' ? 'user_2' : null);

function makeApp({ rateLimitPerMinute }: { rateLimitPerMinute?: number } = {}) {
  const apiRouter = express.Router();
  apiRouter.get('/whoami', (req, res) => res.json({ clerkUserId: req.clerkUserId }));
  return createApp({
    logger: silentLogger,
    store: createFakeStore(),
    webhookHandler: (req, res) => res.status(202).json({ ok: true }),
    apiRouter,
    verifySession,
    rateLimitPerMinute,
  });
}

test('missing bearer token -> 401', async () => {
  const res = await request(makeApp(), 'GET', '/api/whoami');
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { error: 'unauthorized' });
});

test('non-bearer authorization header -> 401', async () => {
  const res = await request(makeApp(), 'GET', '/api/whoami', { headers: { authorization: 'Basic good' } });
  assert.equal(res.status, 401);
});

test('invalid token -> 401', async () => {
  const res = await request(makeApp(), 'GET', '/api/whoami', { headers: { authorization: 'Bearer bad' } });
  assert.equal(res.status, 401);
});

test('valid token reaches the route with the clerk user id', async () => {
  const res = await request(makeApp(), 'GET', '/api/whoami', { headers: { authorization: 'Bearer good' } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { clerkUserId: 'user_1' });
});

test('webhook route does not require a session', async () => {
  const res = await request(makeApp(), 'POST', '/api/webhook', { body: {} });
  assert.equal(res.status, 202);
});

test('request over the per-minute limit from the same user -> 429, other users unaffected', async () => {
  const app = makeApp({ rateLimitPerMinute: 3 });
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/api/whoami`;
    const call = (token: string) => fetch(url, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push(await call('good'));
    assert.deepEqual(statuses, [200, 200, 200, 429]);
    assert.equal(await call('other'), 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('createSessionVerifier returns the subject of a verified token', async () => {
  const verify = createSessionVerifier({
    secretKey: 'sk', authorizedParties: [],
    verifyToken: async () => ({ data: { sub: 'user_9' } }),
  });
  assert.equal(await verify('t'), 'user_9');
});

test('createSessionVerifier returns null when verification reports errors or throws', async () => {
  const withErrors = createSessionVerifier({
    secretKey: 'sk', authorizedParties: [],
    verifyToken: async () => ({ errors: [new Error('expired')] }),
  });
  const throwing = createSessionVerifier({
    secretKey: 'sk', authorizedParties: [],
    verifyToken: async () => { throw new Error('bad'); },
  });
  assert.equal(await withErrors('t'), null);
  assert.equal(await throwing('t'), null);
});

test('createSessionVerifier passes authorized parties to clerk', async () => {
  let seen: { secretKey: string; authorizedParties?: string[] } | undefined;
  const verify = createSessionVerifier({
    secretKey: 'sk', authorizedParties: ['https://app.dev'],
    verifyToken: async (token, options) => { seen = options; return { data: { sub: 'u' } }; },
  });
  await verify('t');
  assert.deepEqual(seen?.authorizedParties, ['https://app.dev']);
  assert.equal(seen?.secretKey, 'sk');
});
