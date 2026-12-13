/**
 * Local-only request guard.
 *
 * Braid's API can launch coding agents that run with permission prompts disabled,
 * so it must only ever answer the Braid UI itself and local non-browser clients
 * (CLI, MCP bridge, tests). Binding to 127.0.0.1 is not enough on its own:
 * - any website the user opens can send requests to http://127.0.0.1:<port> (CSRF);
 * - a DNS-rebinding domain can resolve to 127.0.0.1 and talk to the API as same-origin.
 *
 * The guard therefore requires:
 * 1. a loopback `Host` header (defeats DNS rebinding);
 * 2. a loopback `Origin` header when one is present (defeats cross-site fetch/form/WebSocket);
 * 3. no `Sec-Fetch-Site: cross-site` (defense in depth for requests sent without Origin).
 * Requests without Origin (curl, Node fetch, the MCP bridge) are allowed.
 */

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOOPBACK_HOSTNAMES.has(h) || h.endsWith(".localhost");
}

/** Validates a `Host` header value such as `127.0.0.1:4310` or `[::1]:4310`. */
export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  try {
    const url = new URL(`http://${host}`);
    return isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

/** Validates a browser `Origin` header. `null` and non-http(s) origins are rejected. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

export interface LocalRequestHeaders {
  host?: string;
  origin?: string;
  secFetchSite?: string;
}

/** Returns a rejection reason, or null when the request is allowed. */
export function checkLocalRequest(headers: LocalRequestHeaders): string | null {
  if (!isLoopbackHostHeader(headers.host)) {
    return "Rejected: Host header must be a loopback address (127.0.0.1 / localhost).";
  }
  if (headers.origin !== undefined && !isLoopbackOrigin(headers.origin)) {
    return "Rejected: cross-origin requests are not allowed.";
  }
  if (headers.secFetchSite === "cross-site") {
    return "Rejected: cross-site requests are not allowed.";
  }
  return null;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Extracts guard-relevant headers from a Node/Express request header map. */
export function readLocalRequestHeaders(
  headers: Record<string, string | string[] | undefined>
): LocalRequestHeaders {
  return {
    host: headerValue(headers.host),
    origin: headerValue(headers.origin),
    secFetchSite: headerValue(headers["sec-fetch-site"]),
  };
}
