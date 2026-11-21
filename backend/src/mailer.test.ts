import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailer, type ResendLike } from './mailer.js';
import { silentLogger } from './testing/logger.js';

type Message = Parameters<ResendLike['emails']['send']>[0];

function fakeResend(result = { data: { id: 'e1' } }) {
  const sent: Message[] = [];
  return { sent, emails: { async send(message: Message) { sent.push(message); return result; } } };
}

test('sends from the configured address to the given recipient', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'Beacon <a@b.dev>' }, { resend, logger: silentLogger });
  await mailer.sendAlertEmail('s', 't', '<p>h</p>', 'me@example.com');
  assert.deepEqual(resend.sent[0].to, ['me@example.com']);
  assert.equal(resend.sent[0].from, 'Beacon <a@b.dev>');
});

test('no recipient -> nothing sent', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'x' }, { resend, logger: silentLogger });
  await mailer.sendAlertEmail('s', 't', 'h', null);
  assert.equal(resend.sent.length, 0);
});

test('no api key -> nothing sent', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: null, alertFromEmail: 'x' }, { resend, logger: silentLogger });
  await mailer.sendAlertEmail('s', 't', 'h', 'me@example.com');
  assert.equal(resend.sent.length, 0);
});

test('provider errors do not throw', async () => {
  const resend = { emails: { async send() { throw new Error('down'); } } };
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'x' }, { resend, logger: silentLogger });
  await mailer.sendAlertEmail('s', 't', 'h', 'me@example.com');
});
