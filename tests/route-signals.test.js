import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractRouteSignals, nextSignalAhead, dueSignalAnnouncement, fewestSignalIndexes } from '../lib/route-signals.js';

// A straight 1 km road sampled every 100 m: point i is i*100 m along, lng grows with distance.
const points = Array.from({ length: 11 }, (_, i) => [76 + i * 0.001, 10]);
const cum = Array.from({ length: 11 }, (_, i) => i * 100);
const edge = (end, extra = {}) => ({ begin_shape_index: end - 1, end_shape_index: end, ...extra });

test('extractRouteSignals reads both signal flags and places them at the edge end', () => {
  const edges = [edge(3, { traffic_signal: true }), edge(6, { end_node: { traffic_signal: true } }), edge(8)];
  const out = extractRouteSignals(edges, points, cum);
  assert.deepEqual(out.map((s) => s.distAlongM), [300, 600]);
  assert.deepEqual(out[0].lngLat, points[3]);
});

test('extractRouteSignals merges the two flags on one junction and near-duplicate nodes', () => {
  const edges = [edge(4, { traffic_signal: true, end_node: { traffic_signal: true } }), edge(5, { traffic_signal: true })];
  // 400 m and 500 m are 100 m apart: separate. Same index flagged twice: one.
  assert.equal(extractRouteSignals(edges, points, cum).length, 2);
  const close = [edge(4, { traffic_signal: true }), { begin_shape_index: 4, end_shape_index: 4, traffic_signal: true }];
  assert.equal(extractRouteSignals(close, points, cum).length, 1);
  assert.equal(extractRouteSignals(close, points, cum, { mergeM: 0 }).length, 2);
});

test('extractRouteSignals drops signals hugging the start or the destination', () => {
  const near = [{ end_shape_index: 0, traffic_signal: true }, edge(10, { traffic_signal: true }), edge(5, { traffic_signal: true })];
  assert.deepEqual(extractRouteSignals(near, points, cum).map((s) => s.distAlongM), [500]);
});

test('extractRouteSignals rescales a downsampled shape to the real route length', () => {
  const out = extractRouteSignals([edge(5, { traffic_signal: true })], points, cum, { totalDistM: 2000 });
  assert.equal(out[0].distAlongM, 1000);
});

test('extractRouteSignals is defensive about odd input', () => {
  assert.deepEqual(extractRouteSignals(undefined, points, cum), []);
  assert.deepEqual(extractRouteSignals([null, {}, { traffic_signal: true }, { end_shape_index: 99, traffic_signal: true }], points, cum), []);
  assert.deepEqual(extractRouteSignals([edge(3, { traffic_signal: false, end_node: { traffic_signal: false } })], points, cum), []);
});

test('nextSignalAhead skips signals already passed', () => {
  const signals = [{ distAlongM: 100 }, { distAlongM: 400 }];
  assert.equal(nextSignalAhead(signals, 50).distAlongM, 100);
  assert.equal(nextSignalAhead(signals, 98).distAlongM, 400, 'within slack counts as passed');
  assert.equal(nextSignalAhead(signals, 500), null);
  assert.equal(nextSignalAhead(undefined, 0), null);
});

const cfg = { leadM: 150, minSpokenM: 20, groupM: 150, turnSuppressM: 60, nextManeuverDistM: 900 };

test('dueSignalAnnouncement waits until the signal is inside the lead distance', () => {
  const signals = [{ distAlongM: 1000 }];
  assert.equal(dueSignalAnnouncement(signals, 700, new Set(), cfg), null);
  const due = dueSignalAnnouncement(signals, 880, new Set(), cfg);
  assert.equal(due.speak, true);
  assert.equal(due.distM, 120);
  assert.deepEqual(due.keys, [1000]);
});

test('dueSignalAnnouncement ignores handled signals and signals behind', () => {
  const signals = [{ distAlongM: 1000 }, { distAlongM: 2000 }];
  assert.equal(dueSignalAnnouncement(signals, 1100, new Set([2000]), cfg), null);
  assert.equal(dueSignalAnnouncement(signals, 1900, new Set([1000]), cfg).keys[0], 2000);
});

test('dueSignalAnnouncement groups close signals into one announcement', () => {
  const signals = [{ distAlongM: 1000 }, { distAlongM: 1100 }, { distAlongM: 1200 }, { distAlongM: 2000 }];
  const due = dueSignalAnnouncement(signals, 900, new Set(), cfg);
  assert.equal(due.count, 3);
  assert.deepEqual(due.keys, [1000, 1100, 1200]);
});

test('dueSignalAnnouncement stays silent when too close, or when a turn cue covers the signal', () => {
  const signals = [{ distAlongM: 1000 }];
  const tooClose = dueSignalAnnouncement(signals, 990, new Set(), cfg);
  assert.equal(tooClose.speak, false);
  assert.deepEqual(tooClose.keys, [1000], 'still marked handled so it never fires late');
  // Next turn 130 m ahead, signal 120 m ahead: the turn cue covers it.
  const covered = dueSignalAnnouncement(signals, 880, new Set(), { ...cfg, nextManeuverDistM: 130 });
  assert.equal(covered.speak, false);
  assert.equal(dueSignalAnnouncement(signals, 880, new Set(), { ...cfg, nextManeuverDistM: null }).speak, true);
});

test('fewestSignalIndexes marks the lowest counts only when options genuinely differ', () => {
  assert.deepEqual([...fewestSignalIndexes([7, 3, 5])], [1]);
  assert.deepEqual([...fewestSignalIndexes([3, 3, 5])], [0, 1]);
  assert.equal(fewestSignalIndexes([4, 4]).size, 0, 'all equal: nothing to compare');
  assert.equal(fewestSignalIndexes([4]).size, 0, 'single option');
  assert.equal(fewestSignalIndexes([4, null]).size, 0, 'a count is still missing');
});
