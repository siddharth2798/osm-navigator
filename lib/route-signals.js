// Pure helpers for traffic signals along a planned drive route. They read Valhalla's /trace_attributes answer (the same
// call that already supplies speed limits), so there is no extra upstream and no extra data leaves the device.
//
// Valhalla flags a signal two ways per edge: `edge.traffic_signal` (the directional flag, set on nearly every real
// signalised junction in a check against Bengaluru) and `edge.end_node.traffic_signal` (the node-level flag). Both mean
// "a signal sits at the end of this edge", so both are placed at the edge's end_shape_index. That end-of-edge reading
// follows Valhalla's cost model but has not been confirmed against its source, so a signal can be off by up to one edge
// length if it is actually the start node.

/**
 * @param {object[]} edges Valhalla trace_attributes `edges`.
 * @param {number[][]} points [lng, lat] of the shape that was sent, indexed like the edges' shape indices.
 * @param {number[]} cumDistM Cumulative metres at each of those points (same length as `points`).
 * @param {{totalDistM?: number, mergeM?: number, edgeTrimM?: number}} [opts]
 *   totalDistM: real route length; distances are rescaled to it, since `points` may be a downsample of the route.
 *   mergeM: signals closer than this are one (dual carriageways and flag overlap produce near-duplicates).
 *   edgeTrimM: signals this close to the start or the destination are dropped (nothing useful to announce).
 * @returns {{distAlongM: number, lngLat: number[]}[]} ascending by distAlongM.
 */
export function extractRouteSignals(edges, points, cumDistM, opts = {}) {
  const { totalDistM, mergeM = 25, edgeTrimM = 30 } = opts;
  if (!Array.isArray(edges) || !Array.isArray(points) || !Array.isArray(cumDistM) || !cumDistM.length) return [];
  const sampledLenM = cumDistM[cumDistM.length - 1];
  const scale = Number.isFinite(totalDistM) && totalDistM > 0 && sampledLenM > 0 ? totalDistM / sampledLenM : 1;
  const routeLenM = Number.isFinite(totalDistM) && totalDistM > 0 ? totalDistM : sampledLenM;

  const raw = [];
  for (const edge of edges) {
    if (!edge) continue;
    const flagged = edge.traffic_signal === true || (edge.end_node && edge.end_node.traffic_signal === true);
    if (!flagged) continue;
    const idx = edge.end_shape_index;
    if (!Number.isInteger(idx) || idx < 0 || idx >= cumDistM.length || !points[idx]) continue;
    raw.push({ distAlongM: cumDistM[idx] * scale, lngLat: points[idx] });
  }
  raw.sort((a, b) => a.distAlongM - b.distAlongM);

  const out = [];
  for (const s of raw) {
    if (s.distAlongM < edgeTrimM || s.distAlongM > routeLenM - edgeTrimM) continue;
    const last = out[out.length - 1];
    if (last && s.distAlongM - last.distAlongM < mergeM) continue;
    out.push(s);
  }
  return out;
}

/** The first signal still ahead of `traveledM` (with a little slack so one you are standing on counts as passed). */
export function nextSignalAhead(signals, traveledM, slackM = 5) {
  if (!Array.isArray(signals)) return null;
  return signals.find((s) => s.distAlongM > traveledM + slackM) || null;
}

/**
 * Decides whether a spoken heads-up is due for the next un-announced signal, and which signals it covers.
 * Pure so the rules are testable: the caller owns the Set of already-handled signal keys and the speaking itself.
 *
 * @returns {null | {speak: boolean, distM: number, count: number, keys: number[]}} null when nothing is due yet.
 *   `keys` are every signal that should be marked handled (the announced one plus any grouped in with it), `speak` is
 *   false when the signal is handled silently (too close to say anything useful, or a turn cue already covers it).
 */
export function dueSignalAnnouncement(signals, traveledM, handled, cfg) {
  if (!Array.isArray(signals)) return null;
  const { leadM, minSpokenM, groupM, turnSuppressM, nextManeuverDistM } = cfg;
  const idx = signals.findIndex((s) => s.distAlongM > traveledM && !handled.has(s.distAlongM));
  if (idx === -1) return null;
  const first = signals[idx];
  const distM = first.distAlongM - traveledM;
  if (distM > leadM) return null;

  const keys = [first.distAlongM];
  let count = 1;
  for (let j = idx + 1; j < signals.length && signals[j].distAlongM - signals[j - 1].distAlongM <= groupM; j++) {
    keys.push(signals[j].distAlongM);
    count += 1;
  }
  // A turn right at (or just past) the signal already gets its own cue; saying both would talk over it.
  const turnCovers = Number.isFinite(nextManeuverDistM) && Math.abs(nextManeuverDistM - distM) <= turnSuppressM;
  return { speak: distM >= minSpokenM && !turnCovers, distM, count, keys };
}

/** Which route options have the fewest signals. Empty unless every option has a count and they are not all equal. */
export function fewestSignalIndexes(counts) {
  if (!Array.isArray(counts) || counts.length < 2 || counts.some((c) => !Number.isInteger(c))) return new Set();
  const min = Math.min(...counts);
  if (counts.every((c) => c === min)) return new Set();
  return new Set(counts.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0));
}
