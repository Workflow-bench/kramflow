// Cross-site write refusal (release candidate, 8 December 2026). Session cookies default to SameSite=Lax, which already keeps
// them off most cross-site POSTs; this is the explicit second check for every state-changing /api request.
//
// Refused: an unsafe method whose browser says the request came from another site (Sec-Fetch-Site: cross-site), or whose
// Origin header names a different host than the request. Allowed: same-origin and same-site browser requests, and requests
// with no Origin and no Sec-Fetch-Site (servers, scripts, signed webhooks, the External API with its own key).
// Exempt paths authenticate with a key or a signature, never with the cookie, so a browser cookie adds nothing there.
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const EXEMPT: RegExp[] = [/^\/api\/v1\//, /^\/api\/events\/[^/]+\/connectors\/[^/]+\/webhook$/];

export function crossSiteRefusal(input: { method: string; pathname: string; host: string | null; origin: string | null; secFetchSite: string | null }): string | null {
  if (SAFE.has(input.method.toUpperCase())) return null;
  if (!input.pathname.startsWith("/api/")) return null;
  if (EXEMPT.some((re) => re.test(input.pathname))) return null;
  if (input.secFetchSite === "cross-site") return "cross_site";
  if (input.origin && input.origin !== "null") {
    let originHost: string;
    try {
      originHost = new URL(input.origin).host;
    } catch {
      return "bad_origin";
    }
    if (!input.host || originHost.toLowerCase() !== input.host.toLowerCase()) return "cross_origin";
  } else if (input.origin === "null") {
    return "opaque_origin";
  }
  return null;
}
