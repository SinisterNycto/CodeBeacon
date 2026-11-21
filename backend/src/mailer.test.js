const test = require('node:test');
const assert = require('node:assert/strict');
const { createMailer } = require('./mailer');

function fakeResend(result = { data: { id: 'e1' } }) {
  const sent = [];
  return { sent, emails: { async send(message) { sent.push(message); return result; } } };
}

test('sends from the configured address to the given recipient', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'Beacon <a@b.dev>' }, { resend });
  await mailer.sendAlertEmail('s', 't', '<p>h</p>', 'me@example.com');
  assert.deepEqual(resend.sent[0].to, ['me@example.com']);
  assert.equal(resend.sent[0].from, 'Beacon <a@b.dev>');
});

test('no recipient -> nothing sent', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'x' }, { resend });
  await mailer.sendAlertEmail('s', 't', 'h', null);
  assert.equal(resend.sent.length, 0);
});

test('no api key -> nothing sent', async () => {
  const resend = fakeResend();
  const mailer = createMailer({ resendApiKey: null, alertFromEmail: 'x' }, { resend });
  await mailer.sendAlertEmail('s', 't', 'h', 'me@example.com');
  assert.equal(resend.sent.length, 0);
});

test('provider errors do not throw', async () => {
  const resend = { emails: { async send() { throw new Error('down'); } } };
  const mailer = createMailer({ resendApiKey: 'k', alertFromEmail: 'x' }, { resend });
  await mailer.sendAlertEmail('s', 't', 'h', 'me@example.com');
});
