import { describe, it, expect, vi, beforeEach } from "vitest";
import { DdbClient } from "../../src/api/client.js";
import { TtlCache } from "../../src/cache/lru.js";
import { CircuitBreaker, RateLimiter, HttpError } from "../../src/resilience/index.js";

vi.mock("../../src/api/auth.js", () => ({
  getCobaltToken: vi.fn(),
  getAllCookies: vi.fn(),
  buildAuthHeadersFromCookies: vi.fn(),
  getCobaltSession: vi.fn(),
  clearCobaltTokenCache: vi.fn(),
  buildAuthHeaders: vi.fn(),
}));

const mockGetCobaltToken = await import("../../src/api/auth.js").then(
  (m) => m.getCobaltToken as ReturnType<typeof vi.fn>
);
const mockClearCobaltTokenCache = await import("../../src/api/auth.js").then(
  (m) => m.clearCobaltTokenCache as ReturnType<typeof vi.fn>
);
const mockGetAllCookies = await import("../../src/api/auth.js").then(
  (m) => m.getAllCookies as ReturnType<typeof vi.fn>
);

describe("DdbClient", () => {
  let client: DdbClient;
  let mockCache: TtlCache<unknown>;
  let mockCircuitBreaker: CircuitBreaker;
  let mockRateLimiter: RateLimiter;
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockCache = {
      get: vi.fn(),
      set: vi.fn(),
      invalidate: vi.fn(),
    } as unknown as TtlCache<unknown>;

    mockCircuitBreaker = {
      execute: vi.fn((fn) => fn()),
    } as unknown as CircuitBreaker;

    mockRateLimiter = {
      acquire: vi.fn().mockResolvedValue(undefined),
    } as unknown as RateLimiter;

    client = new DdbClient(mockCache, mockCircuitBreaker, mockRateLimiter);

    mockFetch = vi.fn();
    global.fetch = mockFetch;

    // Default: character-service URL uses bearer tokens
    mockClearCobaltTokenCache.mockClear();
    mockGetCobaltToken.mockResolvedValue("fake-bearer-token");
    // For non-character-service URLs, provide cookies
    mockGetAllCookies.mockResolvedValue([
      { name: "CobaltSession", value: "fake-session" },
    ]);
  });

  describe("get", () => {
    it("shouldReturnCachedDataWhenCacheHit", async () => {
      const cachedData = { id: 1, name: "Cached Character" };
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(cachedData);

      const result = await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      expect(result).toBe(cachedData);
      expect(mockCache.get).toHaveBeenCalledWith("character:1");
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("shouldFetchFromApiWhenCacheMiss", async () => {
      const apiData = { success: true, data: { id: 1, name: "API Character" } };
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(apiData),
      });

      const result = await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      // client.get unwraps the envelope
      expect(result).toEqual({ id: 1, name: "API Character" });
      expect(mockCache.get).toHaveBeenCalledWith("character:1");
      expect(mockFetch).toHaveBeenCalledWith(
        "https://character-service.dndbeyond.com/character/v5/character/1",
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            Authorization: "Bearer fake-bearer-token",
          }),
        })
      );
    });

    it("shouldStoreResultInCacheAfterFetch", async () => {
      const apiData = { success: true, data: { id: 1, name: "API Character" } };
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(apiData),
      });

      await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1", 300);

      // Cache stores the unwrapped data
      expect(mockCache.set).toHaveBeenCalledWith("character:1", { id: 1, name: "API Character" }, 300);
    });

    it("shouldStoreResultInCacheWithoutTtlWhenNotProvided", async () => {
      const apiData = { success: true, data: { id: 1, name: "API Character" } };
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(apiData),
      });

      await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      expect(mockCache.set).toHaveBeenCalledWith("character:1", { id: 1, name: "API Character" }, undefined);
    });
  });

  describe("put", () => {
    it("shouldSendRequestWithJsonBody", async () => {
      const requestBody = { name: "Updated Character", level: 5 };
      const responseData = { success: true, data: { id: 1, ...requestBody } };
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(responseData),
      });

      const result = await client.put("https://character-service.dndbeyond.com/character/v5/character/1", requestBody);

      expect(result).toEqual({ id: 1, ...requestBody });
      expect(mockFetch).toHaveBeenCalledWith(
        "https://character-service.dndbeyond.com/character/v5/character/1",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify(requestBody),
        })
      );
    });

    it("shouldInvalidateSpecifiedCacheKeys", async () => {
      const responseData = { success: true, data: { id: 1, name: "Updated" } };
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(responseData),
      });

      await client.put("https://character-service.dndbeyond.com/character/v5/character/1", { name: "Updated" }, ["character:1", "characters:list"]);

      expect(mockCache.invalidate).toHaveBeenCalledWith("character:1");
      expect(mockCache.invalidate).toHaveBeenCalledWith("characters:list");
      expect(mockCache.invalidate).toHaveBeenCalledTimes(2);
    });

    it("shouldNotInvalidateCacheWhenKeysNotProvided", async () => {
      const responseData = { success: true, data: { id: 1, name: "Updated" } };
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(responseData),
      });

      await client.put("https://character-service.dndbeyond.com/character/v5/character/1", { name: "Updated" });

      expect(mockCache.invalidate).not.toHaveBeenCalled();
    });
  });

  describe("request error handling", () => {
    beforeEach(() => {
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
    });

    it("shouldThrowHttpErrorWhenResponseNotOk", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        statusText: "Not Found",
      });

      await expect(
        client.get("https://character-service.dndbeyond.com/character/v5/character/999", "character:999")
      ).rejects.toThrow(HttpError);
      await expect(
        client.get("https://character-service.dndbeyond.com/character/v5/character/999", "character:999")
      ).rejects.toThrow("Not found \u2014 it may have been deleted (HTTP 404)");
    });

    it("shouldExplainInaccessibleCharacterOn403", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 403, statusText: "Forbidden" });

      const error = await client
        .get("https://character-service.dndbeyond.com/character/v5/character/999", "character:999")
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).statusCode).toBe(403);
      expect((error as HttpError).message).toBe(
        "Character not found or not accessible to this account (HTTP 403)",
      );
    });

    it("shouldUseGenericAccessMessageOn403ForNonCharacterUrls", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 403, statusText: "Forbidden" });

      const error = await client
        .get("https://character-service.dndbeyond.com/character/v5/character/rest/long", "rest:1", 0, { idempotent: false })
        .catch((e: unknown) => e);

      expect((error as HttpError).statusCode).toBe(403);
      expect((error as HttpError).message).toBe(
        "Access denied by D&D Beyond (HTTP 403). This account may not have access to that resource.",
      );
    });

    it("shouldIncludeUpstreamMessageOn400", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: vi.fn().mockResolvedValue(JSON.stringify({ message: "characterId is not valid" })),
      });

      const error = await client
        .get("https://character-service.dndbeyond.com/character/v5/character/abc", "character:abc")
        .catch((e: unknown) => e);

      expect((error as HttpError).statusCode).toBe(400);
      expect((error as HttpError).message).toBe(
        "D&D Beyond rejected the request (HTTP 400): characterId is not valid",
      );
    });

    it("shouldGiveActionableMessageOn400WithoutBodyMessage", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: vi.fn().mockResolvedValue("<html>oops</html>"),
      });

      const error = await client
        .get("https://character-service.dndbeyond.com/character/v5/character/abc", "character:abc")
        .catch((e: unknown) => e);

      expect((error as HttpError).message).toBe(
        "D&D Beyond rejected the request (HTTP 400). Check the IDs and values sent.",
      );
    });

    it("shouldDescribeServerErrorsWithStatusCode", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: "Internal Server Error" });

      const error = await client
        .get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1", 0, { idempotent: false })
        .catch((e: unknown) => e);

      expect((error as HttpError).statusCode).toBe(500);
      expect((error as HttpError).message).toMatch(/^D&D Beyond server error \(HTTP 500\)/);
    });

    it("shouldKeepRetryableStatusCodesOnHttpError", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 503, statusText: "Service Unavailable" });

      const error = await client
        .post("https://character-service.dndbeyond.com/character/v5/character", { name: "x" })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).statusCode).toBe(503);
      expect((error as HttpError).message).toContain("(HTTP 503)");
    });

    it("shouldSetAuthExpiredFlagWhen401Response", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
      });

      expect(client.isAuthExpired).toBe(false);

      await expect(
        client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1")
      ).rejects.toThrow(HttpError);

      expect(client.isAuthExpired).toBe(true);
    });

    it("shouldNotSetAuthExpiredFlagWhenNon401Error", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        statusText: "Not Found",
      });

      expect(client.isAuthExpired).toBe(false);

      await expect(
        client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1")
      ).rejects.toThrow(HttpError);

      expect(client.isAuthExpired).toBe(false);
    });

    it("shouldThrowErrorWhenNotAuthenticatedForCookieEndpoints", async () => {
      mockGetAllCookies.mockResolvedValue([]);

      await expect(client.get("https://www.dndbeyond.com/api/config/json", "config")).rejects.toThrow(
        "Not authenticated. Run setup_auth for instructions."
      );

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("shouldNotRetryWritesOnServerError", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 503, statusText: "Service Unavailable" });

      await expect(
        client.post("https://character-service.dndbeyond.com/character/v5/character", { name: "x" })
      ).rejects.toThrow(HttpError);
      await expect(
        client.put("https://character-service.dndbeyond.com/character/v5/character/1", { name: "x" })
      ).rejects.toThrow(HttpError);

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("shouldNotRetryStateChangingGetWhenMarkedNonIdempotent", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: "Server Error" });

      await expect(
        client.get("https://character-service.dndbeyond.com/rest/long", "rest:1", 0, { idempotent: false })
      ).rejects.toThrow(HttpError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("shouldRetryIdempotentGetOnTransientStatus", async () => {
      vi.useFakeTimers();
      try {
        mockFetch
          .mockResolvedValueOnce({ ok: false, status: 503, statusText: "Service Unavailable" })
          .mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ success: true, data: { id: 1 } }) });

        const promise = client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");
        await vi.runAllTimersAsync();

        await expect(promise).resolves.toEqual({ id: 1 });
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shouldNotRetryClientErrors", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 400, statusText: "Bad Request" });

      await expect(
        client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1")
      ).rejects.toThrow(HttpError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("shouldClearTokenCacheAndRetryOnceOn401", async () => {
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 401, statusText: "Unauthorized" })
        .mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ success: true, data: { id: 1 } }) });

      const result = await client.put("https://character-service.dndbeyond.com/character/v5/character/1", { a: 1 });

      expect(result).toEqual({ id: 1 });
      expect(mockClearCobaltTokenCache).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(client.isAuthExpired).toBe(false);
    });
  });

  describe("resilience integration", () => {
    beforeEach(() => {
      (mockCache.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
      mockFetch.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ success: true, data: { id: 1 } }),
      });
    });

    it("shouldCallRateLimiterAcquireBeforeEachRequest", async () => {
      await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      expect(mockRateLimiter.acquire).toHaveBeenCalledTimes(1);
    });

    it("shouldWrapRequestInCircuitBreaker", async () => {
      await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      expect(mockCircuitBreaker.execute).toHaveBeenCalledTimes(1);
      expect(mockCircuitBreaker.execute).toHaveBeenCalledWith(expect.any(Function));
    });

    it("shouldCallRateLimiterBeforeCircuitBreaker", async () => {
      const callOrder: string[] = [];

      (mockRateLimiter.acquire as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        callOrder.push("rateLimiter");
      });

      (mockCircuitBreaker.execute as ReturnType<typeof vi.fn>).mockImplementation((fn) => {
        callOrder.push("circuitBreaker");
        return fn();
      });

      await client.get("https://character-service.dndbeyond.com/character/v5/character/1", "character:1");

      expect(callOrder).toEqual(["rateLimiter", "circuitBreaker"]);
    });
  });
});
