const RETRYABLE_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET']);

/** The model answered, but not with JSON we could read, even after a plain-text retry. */
export class ReviewParseError extends Error {
  override name = 'ReviewParseError';
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const e = error as { status?: unknown; response?: { status?: unknown } };
  const status = e.status ?? e.response?.status;
  return typeof status === 'number' ? status : undefined;
}

function codeOf(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  const code = e.code ?? e.cause?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Worth trying again later: rate limits (429), server errors (5xx) and
 * network failures. Works for Octokit and Gemini errors, which both carry an
 * HTTP `status`. Anything else (bad request, auth, unreadable model output)
 * would fail the same way again.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof ReviewParseError) return false;
  const status = statusOf(error);
  if (status !== undefined) return status === 429 || (status >= 500 && status <= 599);
  const code = codeOf(error);
  if (code && RETRYABLE_CODES.has(code)) return true;
  return error instanceof TypeError && error.message === 'fetch failed';
}

/** A short message to store on a run. */
export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}
