// Shared TomTom Flow Segment Data proxy logic, used by both the Pages function and the Worker.
// Exists to keep env.TOMTOM_API_KEY server-side, not for CORS (TomTom already sends CORS headers).
import { JSON_HEADERS, jsonError, toGrid, withEdgeCache } from './edge-cache.js';

const CORS_HEADERS = { 'access-control-allow-origin': '*' };

// ~110 m: TomTom answers with the road segment nearest the point, so this grid is deliberately fine — a coarser one
// could return the neighbouring road. It still collapses repeated polls of the same spot into one upstream call.
const GRID_DEG = 0.001;
const CACHE_TTL_S = 30;
const UPSTREAM_TIMEOUT_MS = 8000;

export async function tomtomTrafficFlow(requestUrl, env) {
  if (!env || !env.TOMTOM_API_KEY) return jsonError(501, 'TOMTOM_API_KEY is not set on this deployment.', CORS_HEADERS);

  const lat = parseFloat(requestUrl.searchParams.get('lat'));
  const lon = parseFloat(requestUrl.searchParams.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return jsonError(400, 'lat and lon (valid coordinates) are required.', CORS_HEADERS);
  }
  const gridLat = toGrid(lat, GRID_DEG);
  const gridLon = toGrid(lon, GRID_DEG);

  return withEdgeCache(`https://tomtom-traffic.internal/flow/${gridLat}/${gridLon}`, CACHE_TTL_S, async () => {
    try {
      const upstream = `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${gridLat},${gridLon}&key=${encodeURIComponent(env.TOMTOM_API_KEY)}`;
      const res = await fetch(upstream, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      // Only the status is logged — never the coordinates or the upstream body.
      if (!res.ok) {
        console.error('[tomtom-traffic-proxy] TomTom returned HTTP', res.status);
        return jsonError(res.status, 'The traffic provider returned an error.', CORS_HEADERS);
      }
      return new Response(await res.text(), { status: 200, headers: { ...JSON_HEADERS, ...CORS_HEADERS } });
    } catch (err) {
      console.error('[tomtom-traffic-proxy] failed to reach TomTom -', err.message);
      return jsonError(502, 'Could not reach the traffic provider.', CORS_HEADERS);
    }
  });
}
