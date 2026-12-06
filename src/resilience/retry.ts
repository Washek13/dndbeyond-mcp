const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503]);

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  /**
   * Only idempotent requests may be retried. When false (POST/PUT/DELETE and
   * state-changing GETs) the function is called exactly once, because a retry after
   * a lost response could apply the change twice.
   */
  idempotent?: boolean;
}

/** Retry only transient HTTP statuses and fetch-level network failures (TypeError). */
function isRetryable(error: unknown): boolean {
  if (error instanceof HttpError) return RETRYABLE_STATUS_CODES.has(error.statusCode);
  return error instanceof TypeError;
}

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const { maxRetries = 3, baseDelayMs = 1000, idempotent = true } = options;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!idempotent || !isRetryable(error) || attempt === maxRetries) throw error;
      const delay = baseDelayMs * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw new Error("Unreachable");
}
