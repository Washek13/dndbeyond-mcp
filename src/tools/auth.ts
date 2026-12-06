import {
  getConfigStatus,
  getConfigLocation,
  getCobaltToken,
  getCachedTokenTtlSeconds,
  CobaltExchangeError,
} from "../api/auth.js";
import type { DdbClient } from "../api/client.js";

interface CallToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
}

function text(t: string): CallToolResult {
  return { content: [{ type: "text", text: t }] };
}

function describeSource(source: string, path: string): string {
  return source === "default"
    ? `file ${path} (default location)`
    : `file ${path} (path set via ${source})`;
}

/**
 * Returns manual setup instructions only. This tool never opens a browser and never
 * writes or reads any cookie.
 */
export async function setupAuth(): Promise<CallToolResult> {
  const { path } = getConfigLocation();
  return text(
    "This server uses a manually supplied D&D Beyond cookie; it does not open a browser or save cookies for you.\n\n" +
      `1. Sign in to dndbeyond.com in your own browser and copy the value of the CobaltSession cookie (browser dev tools > Application/Storage > Cookies).\n` +
      `2. Create the config file at ${path} (override the location with DNDBEYOND_CONFIG_FILE or MCP_CONFIG_FILE) with this shape:\n` +
      '   {"cobaltSession":"<COOKIE>","cookies":[{"name":"CobaltSession","value":"<COOKIE>"}]}\n' +
      `3. Restrict its permissions: chmod 600 ${path}\n` +
      "4. Run check_auth to verify the session. Never share the cookie or the file."
  );
}

/**
 * Real session probe: performs a fresh cobalt-token exchange against
 * auth-service.dndbeyond.com. Reports where the config comes from and what the probe
 * says, but never the cookie value.
 */
export async function checkAuth(_client: DdbClient): Promise<CallToolResult> {
  const status = await getConfigStatus();
  const where = describeSource(status.source, status.path);

  if (!status.hasCookie) {
    return text(
      `Not authenticated — no CobaltSession cookie found in ${where}. ` +
        "Run setup_auth for the file shape and location."
    );
  }

  const notes: string[] = [`Config source: ${where}.`];
  if (status.insecurePermissions) {
    notes.push(`WARNING: the config file is readable by group/others; run chmod 600 "${status.path}".`);
  }

  try {
    await getCobaltToken(true);
  } catch (error) {
    if (error instanceof CobaltExchangeError && (error.status === 401 || error.status === 403)) {
      return text(
        `Session expired or invalid (auth service answered ${error.status}) — refresh the CobaltSession cookie in the config file with a new value from your browser. ${notes.join(" ")}`
      );
    }
    // CobaltExchangeError messages are already scrubbed of cookie values (see api/auth.ts).
    const message = error instanceof Error ? error.message : "unknown error";
    return text(`Could not verify the session: ${message}. ${notes.join(" ")}`);
  }

  const ttl = getCachedTokenTtlSeconds();
  const expiry = ttl !== null ? ` Bearer token valid for about ${Math.round(ttl / 60)} more minutes (it is refreshed automatically).` : "";
  return text(`Authenticated — the cobalt-token exchange succeeded, so the session cookie is valid.${expiry} ${notes.join(" ")}`);
}
