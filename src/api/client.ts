import { TtlCache } from "../cache/lru.js";
import { CircuitBreaker, RateLimiter, withRetry, HttpError } from "../resilience/index.js";
import { getCobaltToken, getAllCookies, clearCobaltTokenCache } from "./auth.js";
import { assertAllowedUrl, guardedFetch } from "./guard.js";

// Character-service sheet URLs: /character/v5/character/{id}, but not /character/v5/character/rest/...
const CHARACTER_URL_PATTERN = /\/character\/v5\/character\/\d+(?:[/?#]|$)/;

/** Reads a `message` field from a JSON error body, if the upstream sent one. */
async function readBodyMessage(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text();
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "message" in parsed) {
      const message = (parsed as { message: unknown }).message;
      if (typeof message === "string" && message.trim() !== "") return message.trim();
    }
  } catch {
    // Body missing, not JSON, or already consumed: the status alone is enough.
  }
  return undefined;
}

/**
 * Builds the HttpError for a non-OK upstream response. The status code always stays in
 * the message so callers and logs can still see it; statuses that drive retry or
 * circuit-breaker behaviour are unchanged (the HttpError keeps the numeric status).
 */
async function httpErrorFor(response: Response, url: string): Promise<HttpError> {
  const status = response.status;
  let message: string;

  switch (true) {
    case status === 400: {
      const detail = await readBodyMessage(response);
      message = `D&D Beyond rejected the request (HTTP 400)${detail ? `: ${detail}` : ". Check the IDs and values sent."}`;
      break;
    }
    case status === 401:
      message = "D&D Beyond session is not authorized (HTTP 401). Run setup_auth to sign in again.";
      break;
    case status === 403:
      message = CHARACTER_URL_PATTERN.test(url)
        ? "Character not found or not accessible to this account (HTTP 403)"
        : "Access denied by D&D Beyond (HTTP 403). This account may not have access to that resource.";
      break;
    case status === 404:
      message = "Not found \u2014 it may have been deleted (HTTP 404)";
      break;
    case status === 429:
      message = "D&D Beyond is rate limiting requests (HTTP 429). Try again shortly.";
      break;
    case status >= 500:
      message = `D&D Beyond server error (HTTP ${status}). The service may be temporarily unavailable; try again shortly.`;
      break;
    default:
      message = `D&D Beyond API error: ${status} ${response.statusText}`;
  }

  return new HttpError(message, status);
}

export class DdbClient {
  private authExpired = false;

  constructor(
    private readonly cache: TtlCache<unknown>,
    private readonly circuitBreaker: CircuitBreaker,
    private readonly rateLimiter: RateLimiter,
  ) {}

  get isAuthExpired(): boolean {
    return this.authExpired;
  }

  invalidateCache(key: string): void {
    this.cache.invalidate(key);
  }

  /**
   * `options.idempotent: false` marks a state-changing GET (e.g. the rest endpoints):
   * it is sent once and never retried.
   */
  async get<T>(url: string, cacheKey: string, ttl?: number, options: { idempotent?: boolean } = {}): Promise<T> {
    const cached = this.cache.get(cacheKey) as T | undefined;
    if (cached !== undefined) return cached;

    const result = await this.request<T>(url, { method: "GET" }, options.idempotent ?? true);
    this.cache.set(cacheKey, result, ttl);
    return result;
  }

  /**
   * GET that returns the raw JSON without envelope unwrapping.
   * Used for monster-service which has its own response format.
   */
  async getRaw<T>(url: string, cacheKey: string, ttl?: number): Promise<T> {
    const cached = this.cache.get(cacheKey) as T | undefined;
    if (cached !== undefined) return cached;

    const result = await this.requestRaw<T>(url, { method: "GET" }, true);
    this.cache.set(cacheKey, result, ttl);
    return result;
  }

  async post<T>(url: string, body: unknown, invalidateCacheKeys?: string[]): Promise<T> {
    const result = await this.request<T>(url, {
      method: "POST",
      body: JSON.stringify(body),
    }, false);
    if (invalidateCacheKeys) {
      for (const key of invalidateCacheKeys) {
        this.cache.invalidate(key);
      }
    }
    return result;
  }

  async put<T>(url: string, body: unknown, invalidateCacheKeys?: string[]): Promise<T> {
    const result = await this.request<T>(url, {
      method: "PUT",
      body: JSON.stringify(body),
    }, false);
    if (invalidateCacheKeys) {
      for (const key of invalidateCacheKeys) {
        this.cache.invalidate(key);
      }
    }
    return result;
  }

  async delete<T>(url: string, body: unknown, invalidateCacheKeys?: string[]): Promise<T> {
    const result = await this.request<T>(url, {
      method: "DELETE",
      body: JSON.stringify(body),
    }, false);
    if (invalidateCacheKeys) {
      for (const key of invalidateCacheKeys) {
        this.cache.invalidate(key);
      }
    }
    return result;
  }

  private async requestRaw<T>(url: string, options: RequestInit, idempotent: boolean): Promise<T> {
    await this.rateLimiter.acquire();

    return this.circuitBreaker.execute(() =>
      withRetry(async () => {
        const response = await this.send(url, options);

        if (!response.ok) {
          if (response.status === 401) {
            this.authExpired = true;
          }
          throw await httpErrorFor(response, url);
        }

        return (await response.json()) as T;
      }, { idempotent })
    );
  }

  private async request<T>(url: string, options: RequestInit, idempotent: boolean): Promise<T> {
    await this.rateLimiter.acquire();

    return this.circuitBreaker.execute(() =>
      withRetry(async () => {
        const response = await this.send(url, options);

        if (!response.ok) {
          if (response.status === 401) {
            this.authExpired = true;
          }
          throw await httpErrorFor(response, url);
        }

        const json = await response.json();

        // D&D Beyond APIs use two envelope formats:
        //   Character-service: { id, success, message, data }
        //   Campaign/Waterdeep: { status: "success", data }
        // Unwrap both so callers always receive the data directly.
        if (json && typeof json === "object" && "data" in json) {
          // Character-service envelope: check `success` boolean
          if ("success" in json) {
            if (!json.success) {
              throw new HttpError(
                `D&D Beyond rejected the request (HTTP 400): ${json.message || "Unknown error"}`,
                400,
              );
            }
            return json.data as T;
          }
          // Waterdeep envelope: check `status` string
          if ("status" in json && json.status === "success") {
            return json.data as T;
          }
        }

        return json as T;
      }, { idempotent })
    );
  }

  /**
   * Sends one request. On a 401 the cached bearer token is dropped and the request is
   * sent once more with a freshly exchanged token (a 401 means it was not processed).
   */
  private async send(url: string, options: RequestInit): Promise<Response> {
    let response: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = await this.buildHeaders(url);
      response = await guardedFetch(url, { ...options, headers });
      if (response.status !== 401) return response;
      clearCobaltTokenCache();
    }
    return response as Response;
  }

  private async buildHeaders(url: string): Promise<Record<string, string>> {
    // character-service and monster-service use bearer tokens
    const host = assertAllowedUrl(url).hostname.toLowerCase();
    if (host === "character-service.dndbeyond.com" || host === "monster-service.dndbeyond.com") {
      const token = await getCobaltToken();
      return {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      };
    }

    // dndbeyond.com endpoints use cookies + cobalt token header
    const cookies = await getAllCookies();
    if (cookies.length === 0) throw new Error("Not authenticated. Run setup_auth for instructions.");

    const token = await getCobaltToken();
    const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    return {
      Cookie: cookieStr,
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    };
  }
}
