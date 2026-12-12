import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../lib/limiter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('calls with no argument are spaced at least minIntervalMs apart, in order (existing behaviour)', async () => {
  const wait = createLimiter(60);
  const times = [];
  await Promise.all([1, 2, 3].map(() => wait().then(() => times.push(Date.now()))));
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 55, `gap ${times[1] - times[0]}`);
  assert.ok(times[2] - times[1] >= 55, `gap ${times[2] - times[1]}`);
});

test('resolves true when the caller may proceed', async () => {
  const wait = createLimiter(10);
  assert.equal(await wait(), true);
  assert.equal(await wait(() => false), true, 'a shouldAbort that says "still wanted" lets it through');
});

test('a call that is already stale when its turn comes resolves false and takes no slot', async () => {
  const wait = createLimiter(80);
  await wait();                                    // uses the first slot
  const t0 = Date.now();
  let stale = false;
  const abandoned = wait(() => stale);             // queued behind the first
  stale = true;                                    // the user typed something newer before its turn
  const next = wait();                             // a real, later request
  assert.equal(await abandoned, false);
  assert.equal(await next, true);
  // Had the abandoned call consumed a slot, `next` would wait ~160 ms in total; skipped, only ~80 ms.
  assert.ok(Date.now() - t0 < 140, `took ${Date.now() - t0} ms — the abandoned call must not have used a slot`);
});

test('a call that goes stale WHILE waiting for its slot is dropped at the last moment', async () => {
  const wait = createLimiter(80);
  await wait();
  let stale = false;
  const p = wait(() => stale);
  await sleep(20);
  stale = true;                                    // goes stale mid-wait
  assert.equal(await p, false);
});

test('an abandoned call does not delay or reorder the ones behind it', async () => {
  const wait = createLimiter(40);
  await wait();
  const order = [];
  const a = wait(() => false).then((ok) => order.push(['a', ok])); // shouldAbort() false: still wanted, proceeds
  const b = wait(() => true).then((ok) => order.push(['b', ok]));  // shouldAbort() true: abandoned, resolves false
  const c = wait().then((ok) => order.push(['c', ok]));
  await Promise.all([a, b, c]);
  assert.deepEqual(order, [['a', true], ['b', false], ['c', true]]);
});
