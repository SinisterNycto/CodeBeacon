export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface GenerateRequest {
  model: string;
  /** Trusted instructions. */
  system: string;
  /** The user turn; anything the PR author wrote must already be wrapped as untrusted. */
  prompt: string;
  /** JSON Schema the answer must follow. */
  schema?: object;
  /**
   * Defaults to true. When false the vendor need not enforce the schema and
   * the caller checks the answer itself: Groq's check rejects a whole answer
   * over one missing field, or when gpt-oss puts the answer in its reasoning.
   */
  strict?: boolean;
  /** Left to the vendor's default when unset. */
  temperature?: number;
}

export interface GenerateResponse {
  text: string;
  model: string;
  /** Kept for phase 6 (cost per review); null when the provider doesn't report it. */
  usage: TokenUsage | null;
}

/**
 * The one thing the reviewer needs from a model vendor. Errors must carry the
 * HTTP status as `status` so the queue can tell a rate limit from a bad request.
 */
export interface ModelProvider {
  generate(request: GenerateRequest): Promise<GenerateResponse>;
}

/**
 * An HTTP error from a model vendor we call with fetch. `status` makes
 * `isRetryable` work; `retryAfterSeconds` comes from a Retry-After header.
 */
export class ModelHttpError extends Error {
  override name = 'ModelHttpError';
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
  }
}
