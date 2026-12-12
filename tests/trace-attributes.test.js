import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cumulativeDistancesM, buildSpeedLimitProfile } from '../lib/trace-attributes.js';

test('cumulativeDistancesM starts at 0 and grows with real distance', () => {
  // 0.001 degrees of latitude is about 111 m everywhere.
  const cum = cumulativeDistancesM([[76, 10], [76, 10.001], [76, 10.002]]);
  assert.equal(cum[0], 0);
  assert.ok(Math.abs(cum[1] - 111.2) < 0.5, `got ${cum[1]}`);
  assert.ok(Math.abs(cum[2] - 222.4) < 1, `got ${cum[2]}`);
  assert.deepEqual(cumulativeDistancesM([[76, 10]]), [0]);
  assert.deepEqual(cumulativeDistancesM([]), [0]);
});

test('cumulativeDistancesM shortens east-west degrees by latitude', () => {
  const equator = cumulativeDistancesM([[0, 0], [0.001, 0]])[1];
  const north = cumulativeDistancesM([[0, 60], [0.001, 60]])[1];
  assert.ok(north < equator * 0.55 && north > equator * 0.45);
});

const cum = [0, 100, 250, 400];

test('buildSpeedLimitProfile maps each edge to the distance it begins at', () => {
  const edges = [
    { speed_limit: 50, speed_type: 'tagged', begin_shape_index: 0 },
    { speed_limit: 30, speed_type: 'classified', begin_shape_index: 2 },
  ];
  assert.deepEqual(buildSpeedLimitProfile(edges, cum), [
    { startM: 0, speedLimitKmh: 50, isGuessed: false },
    { startM: 250, speedLimitKmh: 30, isGuessed: true },
  ]);
});

test('buildSpeedLimitProfile skips edges with no limit or a bad index, and sorts the rest', () => {
  const edges = [
    { speed_limit: 40, speed_type: 'tagged', begin_shape_index: 3 },
    { speed_type: 'tagged', begin_shape_index: 1 },
    { speed_limit: 60, speed_type: 'tagged', begin_shape_index: 99 },
    { speed_limit: 60, speed_type: 'tagged', begin_shape_index: -1 },
    null,
    { speed_limit: 20, speed_type: 'tagged', begin_shape_index: 1 },
  ];
  assert.deepEqual(buildSpeedLimitProfile(edges, cum).map((p) => p.startM), [100, 400]);
});

test('buildSpeedLimitProfile returns null when nothing is usable', () => {
  assert.equal(buildSpeedLimitProfile([], cum), null);
  assert.equal(buildSpeedLimitProfile(undefined, cum), null);
  assert.equal(buildSpeedLimitProfile([{ begin_shape_index: 0 }], cum), null);
});
