import { describe, it, expect, vi, afterEach } from "vitest";
import { assertAllowedUrl, guardedFetch, DisallowedHostError } from "../../src/api/guard.js";

describe("assertAllowedUrl", () => {
  it.each([
    "https://www.dndbeyond.com/api/config/json",
    "https://www.dndbeyond.com:443/path",
    "https://character-service.dndbeyond.com/character/v5/character/1",
    "https://monster-service.dndbeyond.com/v1/Monster",
    "https://auth-service.dndbeyond.com/v1/cobalt-token",
    "https://WWW.DNDBEYOND.COM/path",
  ])("allows %s", (url) => {
    expect(() => assertAllowedUrl(url)).not.toThrow();
  });

  it.each([
    ["other host", "https://example.com/"],
    ["suffix lookalike", "https://evildndbeyond.com/"],
    ["subdomain-of-attacker lookalike", "https://dndbeyond.com.evil.com/"],
    ["userinfo trick", "https://dndbeyond.com@evil.com/"],
    ["credentials in URL", "https://user:pw@www.dndbeyond.com/"],
    ["plain http", "http://www.dndbeyond.com/"],
    ["other scheme", "ftp://www.dndbeyond.com/"],
    ["relative url", "/character/v5"],
    ["empty", ""],
    ["bare apex domain", "https://dndbeyond.com/x"],
    ["other subdomain", "https://evil.dndbeyond.com/"],
    ["media subdomain", "https://media.dndbeyond.com/a.png"],
    ["non-default port", "https://www.dndbeyond.com:8443/"],
    ["github", "https://api.github.com/repos/x/y"],
  ])("blocks %s", (_label, url) => {
    expect(() => assertAllowedUrl(url)).toThrow(DisallowedHostError);
  });
});

describe("guardedFetch", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("does not call fetch for a disallowed host", async () => {
    const mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
    await expect(guardedFetch("https://example.com/")).rejects.toThrow(DisallowedHostError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("calls fetch for an allowed host and never follows redirects", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    global.fetch = mockFetch as unknown as typeof fetch;
    await guardedFetch("https://www.dndbeyond.com/a", { method: "GET" });
    expect(mockFetch).toHaveBeenCalledWith(
      "https://www.dndbeyond.com/a",
      expect.objectContaining({ method: "GET", redirect: "manual" })
    );
  });

  it("does not let callers re-enable redirect following", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    global.fetch = mockFetch as unknown as typeof fetch;
    await guardedFetch("https://www.dndbeyond.com/a", { redirect: "follow" });
    expect(mockFetch.mock.calls[0][1].redirect).toBe("manual");
  });
});
