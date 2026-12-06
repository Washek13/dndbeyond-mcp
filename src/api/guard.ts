/**
 * Central network guard. Every outbound HTTP request in this project goes through
 * `guardedFetch`, which refuses anything that is not https on the default port to one of
 * the exact D&D Beyond hosts listed in ALLOWED_HOSTS.
 *
 * The URL (and therefore the host) is validated before the request is made, and
 * redirects are never followed automatically: a 3xx response is returned as-is, so a
 * redirect to another host can never carry the session cookie or bearer token away.
 */

const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "www.dndbeyond.com",
  "character-service.dndbeyond.com",
  "monster-service.dndbeyond.com",
  "auth-service.dndbeyond.com",
]);

export class DisallowedHostError extends Error {
  constructor(detail: string) {
    super(`Blocked outbound request: ${detail}`);
    this.name = "DisallowedHostError";
  }
}

/** Throws unless `rawUrl` is an https URL on the default port for an allowlisted D&D Beyond host. Returns the parsed URL. */
export function assertAllowedUrl(rawUrl: string | URL): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.toString());
  } catch {
    throw new DisallowedHostError("not a valid absolute URL");
  }
  if (url.protocol !== "https:") {
    throw new DisallowedHostError(`protocol "${url.protocol}" is not allowed (https only)`);
  }
  if (url.username || url.password) {
    throw new DisallowedHostError("URLs with embedded credentials are not allowed");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!ALLOWED_HOSTS.has(host)) {
    throw new DisallowedHostError(`host "${host}" is not an allowed D&D Beyond host`);
  }
  // The WHATWG parser reports the default port (443) as "".
  if (url.port !== "") {
    throw new DisallowedHostError(`port "${url.port}" is not allowed (default https port only)`);
  }
  return url;
}

/** fetch() restricted to the allowlisted D&D Beyond hosts over https, with redirects disabled. */
export async function guardedFetch(rawUrl: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = assertAllowedUrl(rawUrl);
  // Fetch the parsed, normalized URL (not the caller's string) so what was checked is what is sent.
  return fetch(url.toString(), { ...init, redirect: "manual" });
}
