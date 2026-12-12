import { readLimitedText } from './read-limited.js';

// Proxies POST requests to a self-hosted Valhalla instance so its real address isn't shipped to the client.
// The address comes from SELF_HOSTED_VALHALLA_URL, a Cloudflare secret/variable set per deployment.
//
// Anyone can reach this route, and every call costs the owner's server CPU, so requests are held to what the app
// really sends: a bounded JSON body, a known action, known costing models, and a capped number of points.
const CORS_HEADERS = { 'access-control-allow-origin': '*' };
const JSON_HEADERS = { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' };

export const VALHALLA_LIMITS = Object.freeze({
  MAX_BODY_BYTES: 65536,   // the app's largest body (a 500-point shape, or a route with an exclude polygon) is ~25 KB
  MAX_LOCATIONS: 25,       // origin + destination + intermediate stops
  MAX_SHAPE_POINTS: 600,   // the app sends at most SPEED_LIMIT_MAX_POINTS = 500
  MAX_POLYGON_POINTS: 2000, // an exclude ring is a Turf buffer of a congested stretch, so it can be long; the body cap still bounds it
  MAX_ALTERNATES: 3,
  UPSTREAM_TIMEOUT_MS: 15000,
});

const ACTIONS = new Set(['route', 'height', 'trace_attributes']);
const COSTINGS = new Set(['auto', 'pedestrian', 'bicycle', 'motor_scooter']);
const ROUTE_KEYS = new Set(['locations', 'costing', 'units', 'alternates', 'costing_options', 'exclude_polygons']);
const HEIGHT_KEYS = new Set(['range', 'shape']);
const TRACE_KEYS = new Set(['shape', 'shape_match', 'costing']);
const LOCATION_KEYS = new Set(['lat', 'lon', 'heading', 'heading_tolerance']);

// Exactly the soft penalties app.js sends for car routing. Anything else (a shortest-path flag, a huge penalty, a
// nested object) is refused so this public proxy cannot be turned into an open Valhalla console.
const AUTO_COSTING_RANGES = Object.freeze({
  use_ferry: [0, 1],
  service_penalty: [0, 100000],
  service_factor: [0, 10],
  alley_factor: [0, 10],
  use_highways: [0, 1],
  toll_booth_penalty: [0, 100000],
});

const jsonResponse = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { ...JSON_HEADERS, ...CORS_HEADERS } });

const isCoordinate = (p) => p && typeof p === 'object' && !Array.isArray(p) && Number.isFinite(p.lat) && Number.isFinite(p.lon)
  && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

const unknownKey = (obj, allowed) => Object.keys(obj).find((k) => !allowed.has(k));

const isLonLat = (pt) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite)
  && Math.abs(pt[0]) <= 180 && Math.abs(pt[1]) <= 90;

function sanitizeLocation(p) {
  if (!isCoordinate(p) || unknownKey(p, LOCATION_KEYS)) return null;
  const out = { lat: p.lat, lon: p.lon };
  if (p.heading !== undefined) {
    if (!Number.isFinite(p.heading) || p.heading < 0 || p.heading > 360) return null;
    out.heading = p.heading;
  }
  if (p.heading_tolerance !== undefined) {
    if (!Number.isFinite(p.heading_tolerance) || p.heading_tolerance < 0 || p.heading_tolerance > 180) return null;
    out.heading_tolerance = p.heading_tolerance;
  }
  return out;
}

/**
 * Rebuilds a request as only the fields the app sends. Returns `{ error }` or `{ body }`.
 * Unknown keys are rejected rather than forwarded: the previous check allowed a valid `locations` array
 * through alongside arbitrary Valhalla options (`filters`, `verbose`, extreme `costing_options`).
 */
export function prepareValhallaBody(action, body) {
  if (!ACTIONS.has(action)) return { error: 'Unknown action.' };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be a JSON object.' };

  if (action === 'route') {
    if (unknownKey(body, ROUTE_KEYS)) return { error: 'Unsupported field in route request.' };
    if (body.costing !== undefined && !COSTINGS.has(body.costing)) return { error: 'Unsupported costing model.' };
    const { locations } = body;
    if (!Array.isArray(locations) || locations.length < 2 || locations.length > VALHALLA_LIMITS.MAX_LOCATIONS) {
      return { error: `locations must list between 2 and ${VALHALLA_LIMITS.MAX_LOCATIONS} points.` };
    }
    const cleanLocations = [];
    for (const loc of locations) {
      const clean = sanitizeLocation(loc);
      if (!clean) return { error: 'Every location needs a valid lat and lon.' };
      cleanLocations.push(clean);
    }
    const out = { locations: cleanLocations };
    if (body.costing !== undefined) out.costing = body.costing;
    if (body.units !== undefined) {
      if (body.units !== 'kilometers') return { error: 'Unsupported units.' };
      out.units = 'kilometers';
    }
    if (body.alternates !== undefined) {
      if (!(Number.isInteger(body.alternates) && body.alternates >= 0 && body.alternates <= VALHALLA_LIMITS.MAX_ALTERNATES)) {
        return { error: `alternates must be an integer from 0 to ${VALHALLA_LIMITS.MAX_ALTERNATES}.` };
      }
      out.alternates = body.alternates;
    }
    if (body.costing_options !== undefined) {
      if (body.costing !== 'auto') return { error: 'Unsupported costing_options.' };
      const opts = body.costing_options;
      if (!opts || typeof opts !== 'object' || Array.isArray(opts) || unknownKey(opts, new Set(['auto']))) {
        return { error: 'Unsupported costing_options.' };
      }
      const auto = opts.auto;
      if (!auto || typeof auto !== 'object' || Array.isArray(auto)) return { error: 'Unsupported costing_options.' };
      const cleanAuto = {};
      for (const [key, value] of Object.entries(auto)) {
        const range = AUTO_COSTING_RANGES[key];
        if (!range || typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1]) {
          return { error: 'Unsupported costing_options.' };
        }
        cleanAuto[key] = value;
      }
      out.costing_options = { auto: cleanAuto };
    }
    if (body.exclude_polygons !== undefined) {
      const rings = body.exclude_polygons;
      const sane = Array.isArray(rings) && rings.length > 0 && rings.length <= 2 && rings.every(
        (ring) => Array.isArray(ring) && ring.length >= 3 && ring.length <= VALHALLA_LIMITS.MAX_POLYGON_POINTS && ring.every(isLonLat),
      );
      if (!sane) return { error: 'exclude_polygons is malformed or too large.' };
      out.exclude_polygons = rings;
    }
    return { body: out };
  }

  const allowed = action === 'height' ? HEIGHT_KEYS : TRACE_KEYS;
  if (unknownKey(body, allowed)) return { error: 'Unsupported field in request.' };
  if (body.costing !== undefined && !COSTINGS.has(body.costing)) return { error: 'Unsupported costing model.' };
  const { shape } = body;
  if (!Array.isArray(shape) || shape.length < 1 || shape.length > VALHALLA_LIMITS.MAX_SHAPE_POINTS) {
    return { error: `shape must list between 1 and ${VALHALLA_LIMITS.MAX_SHAPE_POINTS} valid points.` };
  }
  const cleanShape = [];
  for (const point of shape) {
    if (!isCoordinate(point) || unknownKey(point, new Set(['lat', 'lon']))) {
      return { error: `shape must list between 1 and ${VALHALLA_LIMITS.MAX_SHAPE_POINTS} valid points.` };
    }
    cleanShape.push({ lat: point.lat, lon: point.lon });
  }
  const out = { shape: cleanShape };
  if (action === 'height') {
    if (body.range !== undefined) {
      if (typeof body.range !== 'boolean') return { error: 'range must be a boolean.' };
      out.range = body.range;
    }
    return { body: out };
  }
  if (body.shape_match !== 'edge_walk') return { error: 'Unsupported shape_match.' };
  out.shape_match = 'edge_walk';
  if (body.costing !== undefined) out.costing = body.costing;
  return { body: out };
}

/** Checks a parsed request body for `action`. Returns an error message, or null when it is acceptable. */
export function validateValhallaBody(action, body) {
  return prepareValhallaBody(action, body).error || null;
}

/** Joins the configured base URL with the action. Rejects a non-http(s) base or one that carries credentials,
 * so a bad deployment value cannot turn the proxy into a fetch of an arbitrary scheme. */
export function valhallaUpstream(base, action) {
  let url;
  try { url = new URL(base); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${action}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

export async function valhallaProxy(action, request, env) {
  const upstreamBase = env && env.SELF_HOSTED_VALHALLA_URL;
  if (!upstreamBase) return jsonResponse(501, 'SELF_HOSTED_VALHALLA_URL is not set on this deployment.');
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed.' }), { status: 405, headers: { ...JSON_HEADERS, ...CORS_HEADERS, allow: 'POST' } });
  }

  const text = await readLimitedText(request, VALHALLA_LIMITS.MAX_BODY_BYTES);
  if (text === null) return jsonResponse(413, 'Request body too large.');
  let body;
  try { body = JSON.parse(text); } catch { return jsonResponse(400, 'Body must be valid JSON.'); }
  const prepared = prepareValhallaBody(action, body);
  if (prepared.error) return jsonResponse(400, prepared.error);
  const upstream = valhallaUpstream(upstreamBase, action);
  if (!upstream) return jsonResponse(500, 'SELF_HOSTED_VALHALLA_URL is not a usable http(s) address.');

  try {
    const res = await fetch(upstream, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(prepared.body),
      signal: AbortSignal.timeout(VALHALLA_LIMITS.UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) console.error('[valhalla-proxy] self-hosted Valhalla returned HTTP', res.status, 'for action', action);
    // A 4xx is Valhalla explaining a bad route ("no path could be found") and the app shows that, so it is passed on.
    // A 5xx is the server's own trouble, so its details stay on the server.
    if (res.status >= 500) return jsonResponse(502, 'The routing server returned an error.');
    return new Response(res.body, { status: res.status, headers: { ...JSON_HEADERS, ...CORS_HEADERS } });
  } catch (err) {
    console.error('[valhalla-proxy] failed to reach the self-hosted Valhalla server -', err.message);
    return jsonResponse(502, 'Could not reach the self-hosted Valhalla server.');
  }
}
