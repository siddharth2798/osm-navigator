// Route table for the Worker's /api/* endpoints, kept out of worker.js so it can be unit-tested without a Worker runtime.
//
// Each route lists the HTTP methods it serves. Anything else gets a 405 BEFORE a handler runs: previously every verb
// reached every proxy, so a stray HEAD, OPTIONS or POST could still trigger a (paid) upstream call. CORS preflights
// (OPTIONS) are answered here with a 204, so a preflight never costs an upstream request either.
import { resolveMapsUrl } from './resolve-maps-url.js';
import { openChargePoi } from './opencharge-poi.js';
import { valhallaProxy } from './valhalla-proxy.js';
import { nearbyFlights } from './flights-proxy.js';
import { tomtomTrafficFlow } from './tomtom-traffic-proxy.js';
import { tomtomPlacesSearch } from './tomtom-places-proxy.js';

const GET = ['GET', 'HEAD'];
const POST = ['POST'];

// Handlers take (url, request, env). HEAD is served by the same handler as GET (the body is dropped by the runtime).
export const ROUTES = {
  '/api/resolve-maps-url': { methods: GET, handle: (url) => resolveMapsUrl(url) },
  '/api/opencharge-poi': { methods: GET, handle: (url, _req, env) => openChargePoi(url, env) },
  '/api/valhalla-route': { methods: POST, handle: (_url, req, env) => valhallaProxy('route', req, env) },
  '/api/valhalla-height': { methods: POST, handle: (_url, req, env) => valhallaProxy('height', req, env) },
  '/api/valhalla-trace_attributes': { methods: POST, handle: (_url, req, env) => valhallaProxy('trace_attributes', req, env) },
  // Not used by main's app.js, but must stay live since the personal-branch APK calls this deployed domain
  // (see docs/FLIGHT_TRACKING.md).
  '/api/flights': { methods: GET, handle: (url, _req, env) => nearbyFlights(url, env) },
  '/api/traffic': { methods: GET, handle: (url, _req, env) => tomtomTrafficFlow(url, env) },
  '/api/places': { methods: GET, handle: (url, _req, env) => tomtomPlacesSearch(url, env) },
};

const PREFLIGHT_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

/** Returns a Response for a method-restricted /api route, or null when `url` is not one of these routes. */
export function routeApi(request, env, url = new URL(request.url)) {
  const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
  if (!route) return null;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...PREFLIGHT_HEADERS, 'access-control-allow-methods': `${route.methods.join(', ')}, OPTIONS` },
    });
  }
  if (!route.methods.includes(request.method)) {
    return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
      status: 405,
      headers: {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
        allow: `${route.methods.join(', ')}, OPTIONS`,
      },
    });
  }
  return route.handle(url, request, env);
}
