// Shared TomTom Category Search proxy logic, used by both the Pages function and the Worker.
// API key stays server-side (env.TOMTOM_API_KEY); the term allow-list stops this becoming an open relay.
import { JSON_HEADERS, jsonError, toGrid, withEdgeCache } from './edge-cache.js';

const ALLOWED_TERMS = new Set([
  'petrol station',
  'ev charging station',
  'pharmacy',
  'atm',
  'hospital',
  'restaurant',
  'parking',
  'hotel',
]);

const CORS_HEADERS = { 'access-control-allow-origin': '*' };

// ~550 m: results are ranked and distance-labelled by the client from its true position, so the search centre only
// needs to be roughly right (the radius is at least 100 m, and in practice kilometres).
const GRID_DEG = 0.005;
const CACHE_TTL_S = 60;
const UPSTREAM_TIMEOUT_MS = 8000;

export async function tomtomPlacesSearch(requestUrl, env) {
  if (!env || !env.TOMTOM_API_KEY) return jsonError(501, 'TOMTOM_API_KEY is not set on this deployment.', CORS_HEADERS);

  const term = requestUrl.searchParams.get('term');
  const lat = parseFloat(requestUrl.searchParams.get('lat'));
  const lon = parseFloat(requestUrl.searchParams.get('lon'));
  const radius = Math.max(100, Math.min(parseInt(requestUrl.searchParams.get('radius'), 10) || 5000, 20000));
  if (!ALLOWED_TERMS.has(term) || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return jsonError(400, 'A supported term and valid lat/lon are required.', CORS_HEADERS);
  }
  const gridLat = toGrid(lat, GRID_DEG);
  const gridLon = toGrid(lon, GRID_DEG);

  return withEdgeCache(`https://tomtom-places.internal/${encodeURIComponent(term)}/${gridLat}/${gridLon}/${radius}`, CACHE_TTL_S, async () => {
    try {
      const upstream = `https://api.tomtom.com/search/2/categorySearch/${encodeURIComponent(term)}.json?key=${encodeURIComponent(env.TOMTOM_API_KEY)}&lat=${gridLat}&lon=${gridLon}&radius=${radius}&limit=10`;
      const res = await fetch(upstream, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        console.error('[tomtom-places-proxy] TomTom returned HTTP', res.status, 'for term', term);
        return jsonError(res.status, 'The places provider returned an error.', CORS_HEADERS);
      }
      return new Response(await res.text(), { status: 200, headers: { ...JSON_HEADERS, ...CORS_HEADERS } });
    } catch (err) {
      console.error('[tomtom-places-proxy] failed to reach TomTom -', err.message);
      return jsonError(502, 'Could not reach the places provider.', CORS_HEADERS);
    }
  });
}
