import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getConfigLocation } from "../src/api/auth.js";

describe("test isolation", () => {
  it("never points the auth config at the real home directory", () => {
    const location = getConfigLocation();
    expect(location.source).toBe("DNDBEYOND_CONFIG_FILE");
    expect(location.path.startsWith(join(homedir(), ".dndbeyond-mcp"))).toBe(false);
    expect(existsSync(location.path)).toBe(false);
  });
});
