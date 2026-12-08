import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { requestId } from './logger.js';
import { createTestLogger } from './testing/logger.js';
import { request } from './testing/http.js';
import express from 'express';
import type { IncomingMessage } from 'node:http';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeApp() {
  const { logger, lines } = createTestLogger();
  const apiRouter = express.Router();
  apiRouter.get('/ping', (req, res) => {
    res.json({ ok: true });
  });
  const app = createApp({
    logger,
    webhookHandler: (req, res) => {
      req.log.info('handling webhook');
      res.sendStatus(204);
    },
    apiRouter,
    verifySession: async () => 'user_1',
  });
  return { app, lines };
}

function fakeReq(headers: Record<string, string>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

test('requestId prefers the github delivery id, then a valid x-request-id, then a uuid', () => {
  assert.equal(requestId(fakeReq({ 'x-github-delivery': 'd-1', 'x-request-id': 'r-1' })), 'd-1');
  assert.equal(requestId(fakeReq({ 'x-request-id': 'r-1' })), 'r-1');
  assert.match(requestId(fakeReq({})), UUID);
});

test('webhook request logs carry the delivery id as the request id', async () => {
  const { app, lines } = makeApp();
  await request(app, 'POST', '/api/webhook', { headers: { 'x-github-delivery': 'delivery-1' }, body: {} });
  const handlerLine = lines.find((line) => line.msg === 'handling webhook');
  assert.equal(handlerLine?.req?.id, 'delivery-1');
  const completed = lines.find((line) => line.msg === 'request completed');
  assert.equal(completed?.req?.id, 'delivery-1');
  assert.equal(completed?.res?.statusCode, 204);
});

test('the x-request-id response header echoes the delivery id', async () => {
  const { app } = makeApp();
  const res = await request(app, 'POST', '/api/webhook', { headers: { 'x-github-delivery': 'delivery-2' }, body: {} });
  assert.equal(res.headers.get('x-request-id'), 'delivery-2');
});

test('an invalid x-request-id is replaced by a uuid', async () => {
  const { app } = makeApp();
  const res = await request(app, 'GET', '/healthz', { headers: { 'x-request-id': 'bad id with spaces\n' } });
  assert.match(res.headers.get('x-request-id') ?? '', UUID);
});

test('authorization and signature headers are redacted in request logs', async () => {
  const { app, lines } = makeApp();
  await request(app, 'GET', '/api/ping', { headers: { authorization: 'Bearer secret-token' } });
  await request(app, 'POST', '/api/webhook', { headers: { 'x-hub-signature-256': 'sha256=abc' }, body: {} });
  const text = JSON.stringify(lines);
  assert.ok(!text.includes('secret-token'), 'token leaked into logs');
  assert.ok(!text.includes('sha256=abc'), 'signature leaked into logs');
  assert.ok(text.includes('[Redacted]'));
});

test('/healthz is not logged', async () => {
  const { app, lines } = makeApp();
  await request(app, 'GET', '/healthz');
  assert.equal(lines.length, 0);
});
