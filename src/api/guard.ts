/**
 * Central network guard. Every outbound HTTP request in this project goes through
 * `guardedFetch`, which refuses anything that is not https to dndbeyond.com or one of
 * its subdomains (character-service, monster-service, auth-service, www, ...).
 *
 * The URL (and therefore the host) is validated before the request is made, and
 * redirects are never followed automatically: a 3xx response is returned as-is, so a
 * redirect to another host can never carry the session cookie or bearer token away.
 */

const ALLOWED_DOMAIN = "dndbeyond.com";

export class DisallowedHostError extends Error {
  constructor(detail: string) {
    super(`Blocked outbound request: ${detail}`);
    this.name = "DisallowedHostError";
  }
}

/** Throws unless `rawUrl` is an https URL on dndbeyond.com or a subdomain of it. Returns the parsed URL. */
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
  if (host !== ALLOWED_DOMAIN && !host.endsWith(`.${ALLOWED_DOMAIN}`)) {
    throw new DisallowedHostError(`host "${host}" is not dndbeyond.com or a subdomain`);
  }
  return url;
}

/** fetch() restricted to dndbeyond.com over https, with redirects disabled. */
export async function guardedFetch(rawUrl: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = assertAllowedUrl(rawUrl);
  return fetch(typeof rawUrl === "string" ? rawUrl : url.toString(), { ...init, redirect: "manual" });
}
