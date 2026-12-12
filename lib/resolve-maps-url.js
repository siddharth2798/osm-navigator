// Backend for "resolve a Google Maps short link", shared by functions/api/resolve-maps-url.js and worker.js.
// Follows the redirect server-side (a browser can't read a cross-origin redirect target itself) and
// returns the final URL. ALLOWED_HOSTS stops this from becoming an open redirect-follower.
const ALLOWED_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'www.google.com', 'google.com', 'maps.google.com']);

// Needed for the Android shell, which calls this cross-origin (origin https://localhost); without it
// the browser can't read any response here. `*` is fine — no cookies/credentials involved, and real
// access control is ALLOWED_HOSTS below, not same-origin policy.
const CORS_HEADERS = { 'access-control-allow-origin': '*' };

const MAX_HOPS = 5;           // a share link normally needs one or two redirects
const HOP_TIMEOUT_MS = 5000;

export async function resolveMapsUrl(requestUrl) {
  const target = requestUrl.searchParams.get('url');
  if (!target) return new Response('Bad request', { status: 400, headers: CORS_HEADERS });

  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    return new Response('Bad request', { status: 400, headers: CORS_HEADERS });
  }
  // Extra check alongside the host check: a scheme like javascript://google.com still parses
  // .hostname as "google.com", so the hostname check alone isn't enough.
  if (!isAllowedUrl(targetUrl)) return new Response('Bad request', { status: 400, headers: CORS_HEADERS });

  try {
    // Redirects are followed by hand so every hop is checked against the allow-list BEFORE it is requested. With
    // redirect:'follow' only the final landing page was checked, which meant a link bouncing through an off-list host
    // still caused this Worker to fetch that host first.
    let current = targetUrl;
    for (let hop = 0; ; hop++) {
      const res = await fetch(current.toString(), { redirect: 'manual', signal: AbortSignal.timeout(HOP_TIMEOUT_MS) });
      try { if (res.body) await res.body.cancel(); } catch { /* the body is not needed, only the headers */ }
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) break;
      if (hop >= MAX_HOPS) {
        console.error('[resolve-maps-url] too many redirects');
        return new Response('Upstream error', { status: 502, headers: CORS_HEADERS });
      }
      let next;
      try { next = new URL(location, current); } catch { next = null; }
      if (!next || !isAllowedUrl(next)) {
        console.error('[resolve-maps-url] redirect chain left the allow-list');
        return new Response('Upstream error', { status: 502, headers: CORS_HEADERS });
      }
      current = next;
    }

    const resolvedUrl = unwrapGoogleSorryPage(current.toString());
    return new Response(JSON.stringify({ resolvedUrl }), { status: 200, headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', ...CORS_HEADERS } });
  } catch (err) {
    console.error('[resolve-maps-url] failed to resolve a link -', err.message);
    return new Response('Upstream error', { status: 502, headers: CORS_HEADERS });
  }
}

// Same check used for the initial request URL, every redirect hop and the unwrapped `continue` param below.
function isAllowedUrl(url) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (!ALLOWED_HOSTS.has(url.hostname)) return false;
  // Credentials change which request is sent, and a non-default port is not the public Google site.
  // `https://maps.google.com@127.0.0.1/` has hostname 127.0.0.1 and is already rejected by the host check;
  // this also refuses `https://user:pw@maps.google.com/` and `https://maps.google.com:8443/`.
  if (url.username || url.password) return false;
  const defaultPort = url.protocol === 'https:' ? '443' : '80';
  if (url.port && url.port !== defaultPort) return false;
  return true;
}

// Google sometimes serves a "sorry" anti-abuse interstitial instead of redirecting directly;
// the real destination is in its `continue` param, so unwrap that instead of giving up.
// `continue` is attacker-influenceable, so it gets the same allow-list check before being trusted.
function unwrapGoogleSorryPage(url) {
  try {
    const parsed = new URL(url);
    // An exact host match: endsWith('google.com') alone would also accept look-alikes such as evilgoogle.com.
    const isGoogle = parsed.hostname === 'google.com' || parsed.hostname.endsWith('.google.com');
    if (isGoogle && parsed.pathname.startsWith('/sorry/')) {
      const target = parsed.searchParams.get('continue');
      if (target) {
        const targetUrl = new URL(target, parsed);
        if (isAllowedUrl(targetUrl)) return targetUrl.toString();
      }
    }
  } catch {
    // fall through and return the original URL unchanged
  }
  return url;
}
