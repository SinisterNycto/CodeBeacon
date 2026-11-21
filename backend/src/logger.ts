import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

// Never write credentials or signatures to logs.
const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-signature"]',
  'req.headers["x-hub-signature-256"]',
];

/**
 * JSON logs on stdout. In development, pipe them through pino-pretty
 * (`npm run dev` does) instead of formatting them in process.
 */
export function createLogger(
  { level = 'info', destination }: { level?: string; destination?: DestinationStream } = {},
): Logger {
  const options = { level, redact: { paths: REDACT, censor: '[Redacted]' } };
  return destination ? pino(options, destination) : pino(options);
}

const VALID_REQUEST_ID = /^[\w-]{1,128}$/;

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The id that ties together every log line for one request. For a webhook it
 * is GitHub's delivery id, so a line can be matched to the delivery in the
 * GitHub App's "Recent deliveries" page.
 */
export function requestId(req: IncomingMessage): string {
  const delivery = header(req, 'x-github-delivery');
  if (delivery && VALID_REQUEST_ID.test(delivery)) return delivery;
  const incoming = header(req, 'x-request-id');
  if (incoming && VALID_REQUEST_ID.test(incoming)) return incoming;
  return randomUUID();
}
