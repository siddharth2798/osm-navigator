// Backend for the "find nearby EV charging stations" endpoint, shared by functions/api/opencharge-poi.js and worker.js.
// Keeps OPENCHARGEMAP_API_KEY server-side (env below), since config.js is a public static file
// shipped to every visitor's browser — a secret can't live there.
import { JSON_HEADERS, jsonError, toGrid, withEdgeCache } from './edge-cache.js';

const OCM_BASE_URL = 'https://api.openchargemap.io/v3';
const MAX_RESULTS_CAP = 50; // clamp: anyone can call this endpoint and spend this deployment's OCM quota

// `*` is fine — no cookies/credentials involved; real protection is the API key living only in `env`.
const CORS_HEADERS = { 'access-control-allow-origin': '*' };

// ~550 m: the client labels each station with its distance from the true position, so the search centre only needs
// to be roughly right (the radius is 1-100 km).
const GRID_DEG = 0.005;
const CACHE_TTL_S = 60;
const UPSTREAM_TIMEOUT_MS = 10000;

export async function openChargePoi(requestUrl, env) {
  const key = env && env.OPENCHARGEMAP_API_KEY;
  if (!key) {
    // Distinct status so the client can tell "not configured" apart from "Open Charge Map failed"
    // (see app.js's fetchNearbyChargingStations).
    return jsonError(501, 'OPENCHARGEMAP_API_KEY is not set on this deployment.', CORS_HEADERS);
  }

  const lat = parseFloat(requestUrl.searchParams.get('latitude'));
  const lon = parseFloat(requestUrl.searchParams.get('longitude'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return jsonError(400, 'latitude and longitude (valid coordinates) are required.', CORS_HEADERS);
  }
  const distanceKm = Math.round(Math.min(Math.max(parseFloat(requestUrl.searchParams.get('distance')) || 15, 1), 100));
  const maxResults = Math.min(Math.max(parseInt(requestUrl.searchParams.get('maxresults'), 10) || 25, 1), MAX_RESULTS_CAP);
  const gridLat = toGrid(lat, GRID_DEG);
  const gridLon = toGrid(lon, GRID_DEG);

  return withEdgeCache(`https://ocm.internal/poi/${gridLat}/${gridLon}/${distanceKm}/${maxResults}`, CACHE_TTL_S, async () => {
    const ocmUrl = `${OCM_BASE_URL}/poi?latitude=${gridLat}&longitude=${gridLon}&distance=${distanceKm}&distanceunit=km&maxresults=${maxResults}&key=${encodeURIComponent(key)}`;
    try {
      const res = await fetch(ocmUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      // The status is kept (the client tells a real Open Charge Map failure from this endpoint's own 400/501), but the
      // upstream body is not forwarded, and nothing about the user's position is logged.
      if (!res.ok) {
        console.error('[opencharge-poi] Open Charge Map returned HTTP', res.status);
        return jsonError(res.status, 'Open Charge Map returned an error.', CORS_HEADERS);
      }
      return new Response(res.body, { status: 200, headers: { ...JSON_HEADERS, ...CORS_HEADERS } });
    } catch (err) {
      console.error('[opencharge-poi] failed to reach Open Charge Map -', err.message);
      return jsonError(502, 'Could not reach Open Charge Map.', CORS_HEADERS);
    }
  });
}
