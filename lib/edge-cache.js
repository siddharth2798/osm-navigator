// Short-lived Cloudflare edge cache for the paid-API proxies (TomTom, Open Charge Map, ...).
//
// Every anonymous call to those routes spends the owner's API quota, and CORS is open, so anyone can call them.
// Rounding the coordinates to a grid and caching the answer for a short while means a burst of identical or
// near-identical requests costs one upstream call. It does not stop a determined caller varying the inputs — a
// Cloudflare rate-limiting rule is the real defence (docs/SECURITY.md) — but it removes the cheap abuse.

/**
 * Rounds `value` to the nearest multiple of `step` and prints it with exactly as many decimals as `step` has, so a
 * grid point is never rounded a second time (a 0.005 step needs 3 decimals; 2 would turn 76.245 into 76.25).
 */
export function toGrid(value, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  return (Math.round(value / step) * step).toFixed(decimals);
}

/**
 * Returns the cached response for `keyUrl` if there is one, otherwise calls `produce()` and caches its answer for
 * `ttlSeconds` when it succeeded. `keyUrl` must be an internal, key-free URL — never include an API key in it.
 * Outside Cloudflare (tests, `node`) there is no `caches`, so this simply calls `produce()`.
 */
export async function withEdgeCache(keyUrl, ttlSeconds, produce) {
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const key = new Request(keyUrl);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const response = await produce();
  if (cache && response.ok) {
    const stored = new Response(response.clone().body, response);
    stored.headers.set('cache-control', `public, max-age=${ttlSeconds}`);
    await cache.put(key, stored);
  }
  return response;
}

export const JSON_HEADERS = { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' };

/** A small JSON error response, so upstream error bodies (and anything inside them) never reach the client. */
export function jsonError(status, message, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: message }), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}
