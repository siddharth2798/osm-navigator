import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setBounded } from '../lib/bounded-cache.js';

test('never holds more than max entries, dropping the oldest first', () => {
  const m = new Map();
  for (let i = 0; i < 10; i++) setBounded(m, `k${i}`, i, 3);
  assert.deepEqual([...m.keys()], ['k7', 'k8', 'k9']);
  assert.equal(m.size, 3);
});

test('re-setting an existing key refreshes it instead of growing the map or evicting a newer entry', () => {
  const m = new Map();
  setBounded(m, 'a', 1, 3); setBounded(m, 'b', 2, 3); setBounded(m, 'c', 3, 3);
  setBounded(m, 'a', 99, 3);               // a becomes the newest
  setBounded(m, 'd', 4, 3);                // evicts b, the oldest, not a
  assert.deepEqual([...m.keys()], ['c', 'a', 'd']);
  assert.equal(m.get('a'), 99);
});

test('a map below the limit is left alone, and the same map is returned for chaining', () => {
  const m = new Map();
  assert.equal(setBounded(m, 'x', 1, 5), m);
  assert.equal(m.size, 1);
});

test('a limit of zero keeps nothing (and does not loop forever)', () => {
  const m = new Map();
  setBounded(m, 'x', 1, 0);
  assert.equal(m.size, 0);
});
