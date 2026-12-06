import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  getCobaltSession,
  getAllCookies,
  getConfigLocation,
  getConfigStatus,
  buildAuthHeaders,
  isAuthenticated,
  getCobaltToken,
  clearCobaltTokenCache,
  missingCookieError,
  redactSecrets,
  CobaltExchangeError,
  getUserId,
  parseUserIdFromToken,
} from "../../src/api/auth.js";

vi.mock("node:fs/promises");

const mockReadFile = vi.mocked(readFile);
const mockStat = vi.mocked(stat);

const SECRET = "SUPER-SECRET-COOKIE-VALUE-123";
const DEFAULT_PATH = join(homedir(), ".dndbeyond-mcp", "config.json");

function config(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    cobaltSession: SECRET,
    cookies: [{ name: "CobaltSession", value: SECRET }],
    ...extra,
  });
}

describe("auth", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DNDBEYOND_CONFIG_FILE;
    delete process.env.MCP_CONFIG_FILE;
    clearCobaltTokenCache();
    mockStat.mockResolvedValue({ mode: 0o100600 } as never);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  describe("config location", () => {
    it("defaults to ~/.dndbeyond-mcp/config.json", () => {
      expect(getConfigLocation()).toEqual({ path: DEFAULT_PATH, source: "default" });
    });

    it("honours DNDBEYOND_CONFIG_FILE before MCP_CONFIG_FILE", () => {
      process.env.DNDBEYOND_CONFIG_FILE = "/a/config.json";
      process.env.MCP_CONFIG_FILE = "/b/config.json";
      expect(getConfigLocation()).toEqual({ path: "/a/config.json", source: "DNDBEYOND_CONFIG_FILE" });
    });

    it("honours MCP_CONFIG_FILE", () => {
      process.env.MCP_CONFIG_FILE = "/b/config.json";
      expect(getConfigLocation()).toEqual({ path: "/b/config.json", source: "MCP_CONFIG_FILE" });
    });
  });

  describe("getCobaltSession", () => {
    it("returns null when no config file exists", async () => {
      mockReadFile.mockRejectedValue(new Error("ENOENT: no such file or directory"));
      expect(await getCobaltSession()).toBeNull();
    });

    it("returns the session and reads from the default path", async () => {
      mockReadFile.mockResolvedValue(config());
      expect(await getCobaltSession()).toBe(SECRET);
      expect(mockReadFile).toHaveBeenCalledWith(DEFAULT_PATH, "utf-8");
    });

    it("returns null for invalid JSON", async () => {
      mockReadFile.mockResolvedValue("invalid json");
      expect(await getCobaltSession()).toBeNull();
    });

    it("returns null when cobaltSession is empty", async () => {
      mockReadFile.mockResolvedValue(JSON.stringify({ cobaltSession: "" }));
      expect(await getCobaltSession()).toBeNull();
    });
  });

  describe("getAllCookies", () => {
    it("returns the cookies array", async () => {
      mockReadFile.mockResolvedValue(config());
      expect(await getAllCookies()).toEqual([{ name: "CobaltSession", value: SECRET }]);
    });

    it("falls back to cobaltSession when there is no cookies array", async () => {
      mockReadFile.mockResolvedValue(JSON.stringify({ cobaltSession: SECRET }));
      expect(await getAllCookies()).toEqual([{ name: "CobaltSession", value: SECRET }]);
    });

    it("returns [] when the file is missing", async () => {
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
      expect(await getAllCookies()).toEqual([]);
    });
  });

  describe("buildAuthHeaders / isAuthenticated", () => {
    it("builds cookie headers", () => {
      expect(buildAuthHeaders("abc")).toEqual({
        Cookie: "CobaltSession=abc",
        Accept: "application/json",
        "Content-Type": "application/json",
      });
    });

    it("isAuthenticated is false without a session and true with one", async () => {
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
      expect(await isAuthenticated()).toBe(false);
      mockReadFile.mockResolvedValue(config());
      expect(await isAuthenticated()).toBe(true);
    });
  });

  describe("permission check", () => {
    it("warns on stderr (not stdout) when the file is group/world readable, without leaking content", async () => {
      process.env.DNDBEYOND_CONFIG_FILE = "/perm-test-1/config.json";
      mockReadFile.mockResolvedValue(config());
      mockStat.mockResolvedValue({ mode: 0o100644 } as never);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await getCobaltSession();

      expect(err).toHaveBeenCalledTimes(1);
      const msg = String(err.mock.calls[0][0]);
      expect(msg).toContain("/perm-test-1/config.json");
      expect(msg).toContain("644");
      expect(msg).not.toContain(SECRET);
      expect(log).not.toHaveBeenCalled();
    });

    it("does not warn when the file is 0600", async () => {
      process.env.DNDBEYOND_CONFIG_FILE = "/perm-test-2/config.json";
      mockReadFile.mockResolvedValue(config());
      mockStat.mockResolvedValue({ mode: 0o100600 } as never);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      await getCobaltSession();
      expect(err).not.toHaveBeenCalled();
    });

    it("reports insecure permissions in getConfigStatus without exposing the cookie", async () => {
      process.env.DNDBEYOND_CONFIG_FILE = "/perm-test-3/config.json";
      mockReadFile.mockResolvedValue(config());
      mockStat.mockResolvedValue({ mode: 0o100660 } as never);
      vi.spyOn(console, "error").mockImplementation(() => {});
      const status = await getConfigStatus();
      expect(status).toEqual({
        path: "/perm-test-3/config.json",
        source: "DNDBEYOND_CONFIG_FILE",
        hasCookie: true,
        insecurePermissions: true,
      });
      expect(JSON.stringify(status)).not.toContain(SECRET);
    });
  });

  describe("cookie never leaks", () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
    });

    it("keeps the cookie out of the error when the exchange returns 401", async () => {
      mockReadFile.mockResolvedValue(config());
      global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 401 }) as unknown as typeof fetch;
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      const error = await getCobaltToken(true).catch((e) => e);

      expect(error).toBeInstanceOf(CobaltExchangeError);
      expect((error as CobaltExchangeError).status).toBe(401);
      expect(String(error.message)).not.toContain(SECRET);
      expect(String(error.stack)).not.toContain(SECRET);
      expect(JSON.stringify([err.mock.calls, log.mock.calls])).not.toContain(SECRET);
    });

    it("scrubs the cookie from a network error that happens to echo it", async () => {
      mockReadFile.mockResolvedValue(config());
      global.fetch = vi
        .fn()
        .mockRejectedValue(new Error(`socket hang up (Cookie: CobaltSession=${SECRET})`)) as unknown as typeof fetch;
      const err = vi.spyOn(console, "error").mockImplementation(() => {});

      const error = await getCobaltToken(true).catch((e) => e);

      expect(error).toBeInstanceOf(CobaltExchangeError);
      expect(String(error.message)).not.toContain(SECRET);
      expect(String(error.message)).toContain("[REDACTED]");
      expect(JSON.stringify(err.mock.calls)).not.toContain(SECRET);
    });

    it("keeps the cookie out of the missing-cookie error", () => {
      expect(missingCookieError().message).not.toContain(SECRET);
    });

    it("redactSecrets removes every occurrence and ignores empty secrets", () => {
      expect(redactSecrets(`a ${SECRET} b ${SECRET}`, [SECRET, ""])).toBe("a [REDACTED] b [REDACTED]");
    });
  });

  describe("getCobaltToken", () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
    });

    it("exchanges the cookie against auth-service.dndbeyond.com and caches the token", async () => {
      mockReadFile.mockResolvedValue(config());
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: "bearer-1", ttl: 300 }),
      });
      global.fetch = mockFetch as unknown as typeof fetch;

      expect(await getCobaltToken()).toBe("bearer-1");
      expect(await getCobaltToken()).toBe("bearer-1");
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe("https://auth-service.dndbeyond.com/v1/cobalt-token");

      await getCobaltToken(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("throws the missing-cookie error when no cookie is configured", async () => {
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
      await expect(getCobaltToken()).rejects.toThrow(/No D&D Beyond cookie found/);
    });
  });

  describe("user id", () => {
    const CLAIM = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier";
    // Hand-made unsigned JWT: the payload is all that is read.
    function fakeToken(payload: Record<string, unknown>): string {
      const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return `${b64({ alg: "none" })}.${b64(payload)}.sig`;
    }
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
    });

    it("reads the numeric user id from the nameidentifier claim", () => {
      expect(parseUserIdFromToken(fakeToken({ [CLAIM]: "123456" }))).toBe(123456);
    });

    it("returns null for a token without the claim or with a non-numeric one", () => {
      expect(parseUserIdFromToken(fakeToken({ sub: "x" }))).toBeNull();
      expect(parseUserIdFromToken(fakeToken({ [CLAIM]: "abc" }))).toBeNull();
      expect(parseUserIdFromToken("not-a-jwt")).toBeNull();
      expect(parseUserIdFromToken("a.%%%.c")).toBeNull();
    });

    it("prefers a User.ID cookie and makes no request", async () => {
      mockReadFile.mockResolvedValue(
        JSON.stringify({ cookies: [{ name: "CobaltSession", value: SECRET }, { name: "User.ID", value: "77" }] })
      );
      global.fetch = vi.fn() as unknown as typeof fetch;
      expect(await getUserId()).toBe(77);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("falls back to the cobalt token claim when the config has no User.ID cookie", async () => {
      mockReadFile.mockResolvedValue(config());
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: fakeToken({ [CLAIM]: "4242" }), ttl: 300 }),
      }) as unknown as typeof fetch;
      expect(await getUserId()).toBe(4242);
    });

    it("returns null instead of throwing when there is no cookie or the exchange fails", async () => {
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
      expect(await getUserId()).toBeNull();

      mockReadFile.mockResolvedValue(config());
      global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 401 }) as unknown as typeof fetch;
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await getUserId()).toBeNull();
    });
  });
});
