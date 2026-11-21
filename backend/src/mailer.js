const { Resend } = require('resend');

/**
 * createMailer(config) -> { sendAlertEmail(subject, text, html, to) }.
 * Never throws: a failed alert email must not fail the review.
 */
function createMailer({ resendApiKey, alertFromEmail }, { resend } = {}) {
  const client = resend ?? (resendApiKey ? new Resend(resendApiKey) : null);

  async function sendAlertEmail(subject, text, html, to) {
    if (!to) return;
    if (!resendApiKey || !client) {
      console.warn(`RESEND_API_KEY is not set; skipping alert email "${subject}".`);
      return;
    }
    try {
      const { data, error } = await client.emails.send({ from: alertFromEmail, to: [to], subject, html, text });
      if (error) {
        console.error('Resend API error:', error);
        return;
      }
      console.log(`Alert email sent: ${subject} (id ${data?.id})`);
    } catch (error) {
      console.error('Failed to send alert email:', error);
    }
  }

  return { sendAlertEmail };
}

module.exports = { createMailer };
