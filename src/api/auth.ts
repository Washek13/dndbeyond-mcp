import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { guardedFetch } from "./guard.js";

/**
 * Authentication is browser-free: the user places their CobaltSession cookie in a
 * config file by hand. This module only ever READS that file; it never writes cookies.
 *
 * Security rules for this module:
 *  - the cookie value is never logged and never put in an Error message;
 *  - the config file's contents are never logged (only its path and permission bits).
 */

export type ConfigSource = "default" | "DNDBEYOND_CONFIG_FILE" | "MCP_CONFIG_FILE";

const DEFAULT_CONFIG_FILE = join(homedir(), ".dndbeyond-mcp", "config.json");

/** Resolved on every call so the environment can change (and tests can set it). */
export function getConfigLocation(): { path: string; source: ConfigSource } {
  const dndbeyond = process.env.DNDBEYOND_CONFIG_FILE;
  if (dndbeyond) return { path: dndbeyond, source: "DNDBEYOND_CONFIG_FILE" };
  const generic = process.env.MCP_CONFIG_FILE;
  if (generic) return { path: generic, source: "MCP_CONFIG_FILE" };
  return { path: DEFAULT_CONFIG_FILE, source: "default" };
}

interface CookieEntry {
  name: string;
  value: string;
}

interface AuthConfig {
  cobaltSession?: string;
  cookies?: CookieEntry[];
  savedAt?: string;
}

const warnedPaths = new Set<string>();

/**
 * Warn (on stderr -- stdout is the MCP protocol channel) once per path if the config
 * file is readable by group or others. Returns true when the permissions are too open.
 * Never throws and never reads the file's content.
 */
async function checkConfigPermissions(path: string): Promise<boolean> {
  if (process.platform === "win32") return false;
  try {
    const info = await stat(path);
    if (!info || typeof info.mode !== "number") return false;
    if ((info.mode & 0o077) === 0) return false;
    if (!warnedPaths.has(path)) {
      warnedPaths.add(path);
      console.error(
        `dndbeyond-mcp: WARNING: ${path} is readable by group/others ` +
          `(mode ${(info.mode & 0o777).toString(8)}). Restrict it with: chmod 600 "${path}"`
      );
    }
    return true;
  } catch {
    return false;
  }
}

async function loadConfig(): Promise<AuthConfig | null> {
  const { path } = getConfigLocation();
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch {
    return null;
  }
  await checkConfigPermissions(path);
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as AuthConfig) : null;
  } catch {
    // Deliberately do not include the parse error: it can quote part of the file.
    return null;
  }
}

export async function getCobaltSession(): Promise<string | null> {
  const config = await loadConfig();
  return config?.cobaltSession || null;
}

export async function getAllCookies(): Promise<CookieEntry[]> {
  const config = await loadConfig();
  if (!config) return [];
  if (Array.isArray(config.cookies) && config.cookies.length > 0) return config.cookies;
  // Convenience: a config with only "cobaltSession" is enough.
  if (config.cobaltSession) return [{ name: "CobaltSession", value: config.cobaltSession }];
  return [];
}

export interface ConfigStatus {
  path: string;
  source: ConfigSource;
  /** True when the file exists and holds a CobaltSession value. The value is never returned. */
  hasCookie: boolean;
  /** True when the file is readable by group/others (POSIX only). */
  insecurePermissions: boolean;
}

/** Describe the config without exposing any of its contents. */
export async function getConfigStatus(): Promise<ConfigStatus> {
  const { path, source } = getConfigLocation();
  const hasCookie = (await getCobaltSession()) !== null;
  const insecurePermissions = hasCookie ? await checkConfigPermissions(path) : false;
  return { path, source, hasCookie, insecurePermissions };
}

/** Remove every occurrence of the given secret values from `text`. */
export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[REDACTED]");
  }
  return out;
}

export function missingCookieError(): Error {
  const { path } = getConfigLocation();
  return new Error(
    `No D&D Beyond cookie found. Provide a config file at ${path} ` +
      `(or set DNDBEYOND_CONFIG_FILE / MCP_CONFIG_FILE) containing a CobaltSession cookie. ` +
      `Run setup_auth for the expected format.`
  );
}

export function buildAuthHeaders(cobaltSession: string): Record<string, string> {
  return {
    Cookie: `CobaltSession=${cobaltSession}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

export function buildAuthHeadersFromCookies(cookies: CookieEntry[]): Record<string, string> {
  const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return {
    Cookie: cookieStr,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

export async function isAuthenticated(): Promise<boolean> {
  const session = await getCobaltSession();
  return session !== null;
}

// The saved config usually has no User.ID cookie, so the user id is also read from the claims
// of the cobalt bearer token. The id is a string claim; every endpoint that takes it expects a
// number. (Idea from skorokithakis/dndbeyond-mcp 7d1db1f, Stavros Korokithakis.)
const USER_ID_CLAIM = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier";

/** Read the numeric user id out of a cobalt bearer token (a JWT). Returns null if it is not there. */
export function parseUserIdFromToken(token: string): number | null {
  try {
    const payloadPart = token.split(".")[1];
    if (!payloadPart) return null;
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf-8")) as Record<string, unknown>;
    const userId = Number(payload[USER_ID_CLAIM]);
    return Number.isInteger(userId) && userId > 0 ? userId : null;
  } catch {
    return null;
  }
}

/**
 * The authenticated user's numeric D&D Beyond id: the `User.ID` cookie when the config has
 * one, otherwise the claim in the cobalt token. Returns null (never throws) when neither is
 * available, so callers can fall back to campaign-only behaviour.
 */
export async function getUserId(): Promise<number | null> {
  const cookies = await getAllCookies();
  const userIdCookie = cookies.find((c) => c.name === "User.ID");
  if (userIdCookie) {
    const parsed = parseInt(userIdCookie.value, 10);
    if (!isNaN(parsed)) return parsed;
  }

  try {
    return parseUserIdFromToken(await getCobaltToken());
  } catch {
    return null;
  }
}

const COBALT_TOKEN_URL = "https://auth-service.dndbeyond.com/v1/cobalt-token";

interface CobaltTokenResponse {
  token: string;
  ttl: number;
}

/** Thrown when the cobalt-token exchange fails. `status` is the HTTP status, if any. */
export class CobaltExchangeError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "CobaltExchangeError";
  }
}

let cachedToken: { token: string; expiresAt: number } | null = null;

/** Seconds until the cached bearer token expires, or null if none is cached. */
export function getCachedTokenTtlSeconds(): number | null {
  if (!cachedToken) return null;
  return Math.max(0, Math.round((cachedToken.expiresAt - Date.now()) / 1000));
}

/** Forget any cached bearer token (used by tests and after a 401 response). */
export function clearCobaltTokenCache(): void {
  cachedToken = null;
}

/**
 * Exchange the CobaltSession cookie for a short-lived bearer token. With
 * `forceRefresh` the cache is bypassed, which makes this a real liveness probe.
 */
export async function getCobaltToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAt) {
    return cachedToken.token;
  }

  const cookies = await getAllCookies();
  if (cookies.length === 0) throw missingCookieError();

  const secrets = cookies.map((c) => c.value);
  const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join("; ");

  let response: Response;
  try {
    response = await guardedFetch(COBALT_TOKEN_URL, {
      method: "POST",
      headers: {
        Cookie: cookieStr,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CobaltExchangeError(
      `Cobalt token exchange request failed: ${redactSecrets(reason, secrets)}`
    );
  }

  if (!response.ok) {
    throw new CobaltExchangeError(`Cobalt token exchange failed: ${response.status}`, response.status);
  }

  let data: CobaltTokenResponse;
  try {
    data = (await response.json()) as CobaltTokenResponse;
  } catch {
    throw new CobaltExchangeError("Cobalt token exchange returned an unreadable response");
  }
  if (!data.token) {
    throw new CobaltExchangeError("Cobalt token exchange returned no token");
  }

  // Cache with 30s buffer before TTL expiry
  cachedToken = {
    token: data.token,
    expiresAt: Date.now() + (data.ttl - 30) * 1000,
  };

  return data.token;
}
