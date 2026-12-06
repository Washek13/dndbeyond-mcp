#!/usr/bin/env node
import { startServer } from "./server.js";

// The server speaks MCP over stdio only; there is no network listener.
startServer().catch((error) => {
  console.error("dndbeyond-mcp: fatal error:", error);
  process.exit(1);
});
