// Pure parsing of Valhalla /trace_attributes answers, split out of app.js so it can be tested without a map or a network.

const EARTH_RADIUS_M = 6371008.8;
const toRad = (deg) => (deg * Math.PI) / 180;

/** Great-circle distance in metres between two [lng, lat] points. */
function haversineM(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Cumulative metres at each [lng, lat] point, indexed like trace_attributes' begin/end_shape_index. */
export function cumulativeDistancesM(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineM(points[i - 1], points[i]));
  return cum;
}

/** [{startM, speedLimitKmh, isGuessed}, ...] ascending, or null when no edge carries a usable limit. */
export function buildSpeedLimitProfile(edges, cumDistM) {
  const profile = [];
  (edges || []).forEach((edge) => {
    const speedLimitKmh = edge && typeof edge.speed_limit === 'number' ? edge.speed_limit : null;
    if (speedLimitKmh == null) return; // no posted/known limit for this edge
    const beginIdx = edge.begin_shape_index;
    if (typeof beginIdx !== 'number' || beginIdx < 0 || beginIdx >= cumDistM.length) return;
    profile.push({
      startM: cumDistM[beginIdx],
      speedLimitKmh,
      // 'tagged' is a real posted OSM maxspeed; anything else is Valhalla's guess (de-emphasised in the UI).
      isGuessed: edge.speed_type !== 'tagged',
    });
  });
  profile.sort((a, b) => a.startM - b.startM);
  return profile.length ? profile : null;
}
