import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/api/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/api/auth.js")>("../../src/api/auth.js");
  return {
    ...actual,
    getConfigStatus: vi.fn(),
    getCobaltToken: vi.fn(),
    getCachedTokenTtlSeconds: vi.fn(),
  };
});

import {
  getConfigStatus,
  getCobaltToken,
  getCachedTokenTtlSeconds,
  CobaltExchangeError,
} from "../../src/api/auth.js";
import { checkAuth, setupAuth } from "../../src/tools/auth.js";

const client = { isAuthExpired: false } as unknown as Parameters<typeof checkAuth>[0];
const SECRET = "SUPER-SECRET-COOKIE-VALUE-123";

function textOf(result: { content: Array<{ text: string }> }) {
  return result.content.map((b) => b.text).join("\n");
}

function status(over: Partial<Awaited<ReturnType<typeof getConfigStatus>>> = {}) {
  vi.mocked(getConfigStatus).mockResolvedValue({
    path: "/home/u/.dndbeyond-mcp/config.json",
    source: "default",
    hasCookie: true,
    insecurePermissions: false,
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCachedTokenTtlSeconds).mockReturnValue(600);
});

describe("setupAuth", () => {
  it("returns manual instructions and does not touch the network or any cookie", async () => {
    const text = textOf(await setupAuth());
    expect(text).toMatch(/CobaltSession/);
    expect(text).toMatch(/config\.json/);
    expect(text).toMatch(/chmod 600/);
    expect(getCobaltToken).not.toHaveBeenCalled();
  });
});

describe("checkAuth (real probe)", () => {
  it("reports not authenticated, with the config path, when there is no cookie", async () => {
    status({ hasCookie: false });
    const text = textOf(await checkAuth(client));
    expect(text).toMatch(/^Not authenticated/);
    expect(text).toContain("/home/u/.dndbeyond-mcp/config.json");
    expect(getCobaltToken).not.toHaveBeenCalled();
  });

  it("performs a fresh probe and reports authenticated with source and remaining validity", async () => {
    status();
    vi.mocked(getCobaltToken).mockResolvedValue("a-token");
    const text = textOf(await checkAuth(client));
    expect(getCobaltToken).toHaveBeenCalledWith(true);
    expect(text).toMatch(/^Authenticated/);
    expect(text).toContain("default location");
    expect(text).toContain("10 more minutes");
    expect(text).not.toContain("a-token");
  });

  it("names the env var when the path comes from the environment", async () => {
    status({ source: "DNDBEYOND_CONFIG_FILE", path: "/x/c.json" });
    vi.mocked(getCobaltToken).mockResolvedValue("a-token");
    expect(textOf(await checkAuth(client))).toContain("set via DNDBEYOND_CONFIG_FILE");
  });

  it("reports expired on 401 from the exchange", async () => {
    status();
    vi.mocked(getCobaltToken).mockRejectedValue(new CobaltExchangeError("Cobalt token exchange failed: 401", 401));
    expect(textOf(await checkAuth(client))).toMatch(/^Session expired/);
  });

  it("reports a verification problem (not expiry) on other failures", async () => {
    status();
    vi.mocked(getCobaltToken).mockRejectedValue(new CobaltExchangeError("Cobalt token exchange failed: 503", 503));
    const text = textOf(await checkAuth(client));
    expect(text).toMatch(/^Could not verify/);
    expect(text).not.toMatch(/expired/);
  });

  it("warns about group/world readable config files", async () => {
    status({ insecurePermissions: true });
    vi.mocked(getCobaltToken).mockResolvedValue("a-token");
    expect(textOf(await checkAuth(client))).toMatch(/WARNING.*chmod 600/);
  });

  it("never includes the cookie value in any output", async () => {
    status();
    vi.mocked(getCobaltToken).mockRejectedValue(new CobaltExchangeError("Cobalt token exchange failed: 401", 401));
    expect(textOf(await checkAuth(client))).not.toContain(SECRET);
    vi.mocked(getCobaltToken).mockResolvedValue("a-token");
    expect(textOf(await checkAuth(client))).not.toContain(SECRET);
    expect(textOf(await setupAuth())).not.toContain(SECRET);
  });
});
