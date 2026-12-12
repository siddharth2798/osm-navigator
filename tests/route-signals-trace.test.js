import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractRouteSignals, dueSignalAnnouncement } from '../lib/route-signals.js';
import { cumulativeDistancesM, buildSpeedLimitProfile } from '../lib/trace-attributes.js';

// A trimmed REAL Valhalla answer (see _note in the file): a 4 km drive through Bengaluru with nine signal-flagged
// edges. Hand-built inputs elsewhere prove the logic; this proves it against the shape Valhalla really returns, so a
// change in how Valhalla reports signals shows up here instead of as markers quietly vanishing.
const fx = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/valhalla-trace-bengaluru.json', import.meta.url)), 'utf8'));
const cum = cumulativeDistancesM(fx.points);
const opts = { totalDistM: fx.totalDistM, mergeM: 25, edgeTrimM: 30 };
const signals = extractRouteSignals(fx.edges, fx.points, cum, opts);

test('the fixture really is a Valhalla trace: edges flag signals and carry shape indices', () => {
  assert.ok(fx.edges.length > 50);
  assert.equal(fx.edges.filter((e) => e.traffic_signal === true).length, 9);
  for (const e of fx.edges) {
    assert.ok(Number.isInteger(e.begin_shape_index) && Number.isInteger(e.end_shape_index));
    assert.ok(e.end_shape_index < fx.points.length);
  }
});

test('extractRouteSignals finds the signals on a real route, in order, on the route, away from both ends', () => {
  assert.equal(signals.length, 8, 'nine flagged edges, one of which falls inside the start trim zone');
  for (let i = 0; i < signals.length; i++) {
    const s = signals[i];
    assert.ok(s.distAlongM >= opts.edgeTrimM && s.distAlongM <= fx.totalDistM - opts.edgeTrimM);
    assert.ok(fx.points.some((p) => p[0] === s.lngLat[0] && p[1] === s.lngLat[1]), 'sits exactly on a route vertex');
    if (i > 0) assert.ok(s.distAlongM - signals[i - 1].distAlongM >= opts.mergeM, 'merged closer than mergeM');
  }
});

test('extractRouteSignals scales a downsampled shape back to the real route length', () => {
  // The app sends at most SPEED_LIMIT_MAX_POINTS points; distances must still be relative to the full route.
  const unscaled = extractRouteSignals(fx.edges, fx.points, cum, { mergeM: 25, edgeTrimM: 30 });
  const ratio = fx.totalDistM / cum[cum.length - 1];
  assert.equal(unscaled.length, signals.length);
  assert.ok(Math.abs(signals[3].distAlongM - unscaled[3].distAlongM * ratio) < 0.01);
});

test('buildSpeedLimitProfile still works off the same real response (the shared call did not break speed limits)', () => {
  const profile = buildSpeedLimitProfile(fx.edges, cum);
  assert.equal(profile.length, fx.edges.filter((e) => typeof e.speed_limit === 'number').length);
  assert.ok(profile.every((p, i) => i === 0 || p.startM >= profile[i - 1].startM));
  assert.ok(profile.every((p) => typeof p.speedLimitKmh === 'number' && typeof p.isGuessed === 'boolean'));
});

// Drives the route at one fix per 10 m and applies the same decision the app makes on every position update.
function drive(cfg, signalList = signals) {
  const handled = new Set();
  const cues = [];
  for (let m = 0; m <= fx.totalDistM; m += 10) {
    const due = dueSignalAnnouncement(signalList, m, handled, cfg);
    if (!due) continue;
    due.keys.forEach((k) => handled.add(k));
    cues.push({ atM: m, ...due });
  }
  return { cues, handled };
}
const cfg = { leadM: 100, minSpokenM: 20, groupM: 150, turnSuppressM: 60, nextManeuverDistM: null };

test('driving the real route announces every signal exactly once, ahead of it, never after passing it', () => {
  const { cues, handled } = drive(cfg);
  assert.equal(handled.size, signals.length, 'every signal handled');
  assert.equal(cues.reduce((n, c) => n + c.count, 0), signals.length, 'cues cover each signal once');
  for (const c of cues) {
    assert.ok(c.speak);
    assert.ok(c.distM > 0 && c.distM <= cfg.leadM, `announced ${c.distM} m ahead`);
  }
  assert.deepEqual(cues.map((c) => c.count), [1, 1, 1, 2, 1, 1, 1], 'the two signals ~90 m apart share one cue');
});

test('a longer lead distance (faster driving) announces earlier but still once per signal', () => {
  const { cues } = drive({ ...cfg, leadM: 250 });
  assert.equal(cues.reduce((n, c) => n + c.count, 0), signals.length);
  assert.ok(cues.every((c) => c.distM <= 250));
});

test('a GPS gap that lands very close to a signal consumes it silently instead of speaking late', () => {
  const handled = new Set();
  // First fix after the gap is already 10 m from the 476 m signal: too close to say anything useful.
  const due = dueSignalAnnouncement(signals, signals[1].distAlongM - 10, handled, cfg);
  assert.equal(due.speak, false);
  due.keys.forEach((k) => handled.add(k));
  // A moment later it is behind us and the next signal is still far off: nothing is due, nothing repeats.
  assert.equal(dueSignalAnnouncement(signals, signals[1].distAlongM + 5, handled, cfg), null);
});

test('a turn at the signal silences that signal only; the others are still spoken', () => {
  const handled = new Set();
  const cues = [];
  for (let m = 0; m <= fx.totalDistM; m += 10) {
    // Pretend a turn sits exactly on signal #3 (index 2), nowhere near the rest.
    const turnAt = signals[2].distAlongM;
    const nextManeuverDistM = turnAt > m ? turnAt - m : null;
    const due = dueSignalAnnouncement(signals, m, handled, { ...cfg, nextManeuverDistM });
    if (!due) continue;
    due.keys.forEach((k) => handled.add(k));
    cues.push(due);
  }
  assert.equal(cues.filter((c) => !c.speak).length, 1);
  assert.equal(cues.filter((c) => c.speak).reduce((n, c) => n + c.count, 0), signals.length - 1);
});

test('with no signals on the route nothing is ever due', () => {
  assert.equal(drive(cfg, []).cues.length, 0);
  assert.equal(drive(cfg, extractRouteSignals([], fx.points, cum, opts)).cues.length, 0);
});
