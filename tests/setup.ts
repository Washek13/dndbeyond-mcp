import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests must never read the developer's real cookie/config file. Point the config
// at a path that does not exist; tests that need a config set their own temp path.
process.env.DNDBEYOND_CONFIG_FILE = join(tmpdir(), "dndbeyond-mcp-vitest-nonexistent", "config.json");
delete process.env.MCP_CONFIG_FILE;
