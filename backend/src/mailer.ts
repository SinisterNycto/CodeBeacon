import { Resend } from 'resend';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import type { Mailer } from './types.js';

/** The part of the Resend client we use; tests pass a fake. */
export interface ResendLike {
  emails: {
    send(message: { from: string; to: string[]; subject: string; html: string; text: string }):
      Promise<{ data?: { id?: string } | null; error?: unknown }>;
  };
}

/**
 * createMailer(config) -> { sendAlertEmail(subject, text, html, to) }.
 * Never throws: a failed alert email must not fail the review.
 */
export function createMailer(
  { resendApiKey, alertFromEmail }: Pick<Config, 'resendApiKey' | 'alertFromEmail'>,
  { logger, resend }: { logger: Logger; resend?: ResendLike },
): Mailer {
  const client: ResendLike | null = resend ?? (resendApiKey ? new Resend(resendApiKey) : null);

  async function sendAlertEmail(subject: string, text: string, html: string, to: string | null | undefined) {
    if (!to) return;
    if (!resendApiKey || !client) {
      logger.warn({ subject }, 'RESEND_API_KEY is not set; skipping alert email');
      return;
    }
    try {
      const { data, error } = await client.emails.send({ from: alertFromEmail, to: [to], subject, html, text });
      if (error) {
        logger.error({ err: error, subject }, 'resend rejected the alert email');
        return;
      }
      logger.info({ subject, emailId: data?.id }, 'alert email sent');
    } catch (error) {
      logger.error({ err: error, subject }, 'failed to send alert email');
    }
  }

  return { sendAlertEmail };
}
