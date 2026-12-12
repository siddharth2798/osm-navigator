import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeApi, ROUTES } from '../lib/api-router.js';
import { tomtomTrafficFlow } from '../lib/tomtom-traffic-proxy.js';
import { tomtomPlacesSearch } from '../lib/tomtom-places-proxy.js';
import { openChargePoi } from '../lib/opencharge-poi.js';
import { prepareValhallaBody, valhallaProxy, valhallaUpstream, validateValhallaBody, VALHALLA_LIMITS } from '../lib/valhalla-proxy.js';
import { nearbyFlights } from '../lib/flights-proxy.js';
import { toGrid, withEdgeCache } from '../lib/edge-cache.js';

// These modules call the global fetch() directly (they are Worker modules), so each test swaps globalThis.fetch for
// the duration and records what was requested — the point of most checks below is what was NOT sent upstream.
async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return impl(String(url), init); };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}
const ok = (body = '{}') => async () => new Response(body, { status: 200 });
const ENV = { TOMTOM_API_KEY: 'tt-key', OPENCHARGEMAP_API_KEY: 'ocm-key', SELF_HOSTED_VALHALLA_URL: 'https://valhalla.internal' };
const u = (path) => new URL(`https://example.com${path}`);

// ---------------------------------------------------------------- router

test('every proxy route answers 405 to the wrong method without running its handler', async () => {
  await withFetch(ok(), async (calls) => {
    const wrongMethod = { '/api/traffic': 'POST', '/api/places': 'DELETE', '/api/opencharge-poi': 'PUT', '/api/flights': 'POST',
      '/api/resolve-maps-url': 'POST', '/api/valhalla-route': 'GET', '/api/valhalla-height': 'GET', '/api/valhalla-trace_attributes': 'PATCH' };
    for (const [path, method] of Object.entries(wrongMethod)) {
      const res = await routeApi(new Request(`https://example.com${path}`, { method }), ENV);
      assert.equal(res.status, 405, `${method} ${path}`);
      assert.match(res.headers.get('allow'), /OPTIONS/);
    }
    assert.equal(calls.length, 0, 'no upstream request may be made for a rejected method');
  });
});

test('CORS preflights are answered with 204 and cost no upstream call', async () => {
  await withFetch(ok(), async (calls) => {
    for (const path of Object.keys(ROUTES)) {
      const res = await routeApi(new Request(`https://example.com${path}`, { method: 'OPTIONS' }), ENV);
      assert.equal(res.status, 204, path);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
    }
    assert.equal(calls.length, 0);
  });
});

test('unknown paths fall through (null) so the Worker can serve a static file', () => {
  assert.equal(routeApi(new Request('https://example.com/app.js'), ENV), null);
  assert.equal(routeApi(new Request('https://example.com/api/spots'), ENV), null);
  assert.equal(routeApi(new Request('https://example.com/api/constructor'), ENV), null, 'Object.prototype keys must not match');
});

test('a GET to a GET route reaches its handler', async () => {
  await withFetch(ok('{"flowSegmentData":{}}'), async (calls) => {
    const res = await routeApi(new Request('https://example.com/api/traffic?lat=10&lon=76'), ENV);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
  });
});

// ---------------------------------------------------------------- edge cache helpers

test('toGrid snaps to the grid and prints a stable value', () => {
  assert.equal(toGrid(9.96691, 0.001), '9.967');
  assert.equal(toGrid(9.96749, 0.001), '9.967');
  assert.equal(toGrid(76.2431, 0.005), '76.245');
  assert.equal(toGrid(-33.8688, 0.01), '-33.87');
  assert.equal(toGrid(9.96691, 0.005), '9.965');   // a 0.005 grid keeps its third decimal
  assert.equal(toGrid(12.9716, 0.02), '12.98');
  assert.equal(toGrid(0.0004, 0.001), '0.000');
});

test('withEdgeCache just calls produce() when there is no Cache API (Node)', async () => {
  let n = 0;
  const res = await withEdgeCache('https://x.internal/a', 30, async () => { n++; return new Response('hi'); });
  assert.equal(await res.text(), 'hi');
  assert.equal(n, 1);
});

// ---------------------------------------------------------------- TomTom + Open Charge Map

test('traffic: 501 without a key, 400 on bad coordinates — and neither calls TomTom', async () => {
  await withFetch(ok(), async (calls) => {
    assert.equal((await tomtomTrafficFlow(u('/api/traffic?lat=10&lon=76'), {})).status, 501);
    for (const q of ['', 'lat=abc&lon=76', 'lat=91&lon=76', 'lat=10&lon=181', 'lat=1e308&lon=0', 'lat=10']) {
      assert.equal((await tomtomTrafficFlow(u(`/api/traffic?${q}`), ENV)).status, 400, q);
    }
    assert.equal(calls.length, 0);
  });
});

test('traffic: the upstream point is the gridded one, the key is encoded, and a timeout signal is set', async () => {
  await withFetch(ok(), async (calls) => {
    await tomtomTrafficFlow(u('/api/traffic?lat=9.966912345&lon=76.243187654'), { TOMTOM_API_KEY: 'a&b=c' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /point=9\.967,76\.243&/);
    assert.match(calls[0].url, /key=a%26b%3Dc$/);
    assert.ok(calls[0].init.signal);
  });
});

test('traffic: an upstream error becomes a generic body (status kept, upstream text dropped)', async () => {
  await withFetch(async () => new Response('SECRET upstream detail with key=abc', { status: 403 }), async () => {
    const res = await tomtomTrafficFlow(u('/api/traffic?lat=10&lon=76'), ENV);
    assert.equal(res.status, 403);
    assert.ok(!(await res.text()).includes('SECRET'));
  });
});

test('places: bad terms and coordinates are rejected before any upstream call; a good one is gridded', async () => {
  await withFetch(ok(), async (calls) => {
    assert.equal((await tomtomPlacesSearch(u('/api/places?term=casino&lat=10&lon=76'), ENV)).status, 400);
    assert.equal((await tomtomPlacesSearch(u('/api/places?term=atm&lat=999&lon=76'), ENV)).status, 400);
    assert.equal((await tomtomPlacesSearch(u('/api/places?term=atm&lat=10&lon=76'), {})).status, 501);
    assert.equal(calls.length, 0);
    await tomtomPlacesSearch(u('/api/places?term=atm&lat=9.96691&lon=76.24318&radius=999999'), ENV);
    assert.match(calls[0].url, /lat=9\.965&lon=76\.245&radius=20000/);
  });
});

test('Open Charge Map: coordinates are range-checked (1e308 used to pass), gridded, clamped; no key => 501', async () => {
  await withFetch(ok('[]'), async (calls) => {
    assert.equal((await openChargePoi(u('/api/opencharge-poi?latitude=10&longitude=76'), {})).status, 501);
    for (const q of ['latitude=1e308&longitude=0', 'latitude=91&longitude=0', 'latitude=0&longitude=-181', 'latitude=x&longitude=1']) {
      assert.equal((await openChargePoi(u(`/api/opencharge-poi?${q}`), ENV)).status, 400, q);
    }
    assert.equal(calls.length, 0);
    await openChargePoi(u('/api/opencharge-poi?latitude=9.96691&longitude=76.24318&distance=5000&maxresults=9999'), ENV);
    assert.match(calls[0].url, /latitude=9\.965&longitude=76\.245&distance=100&distanceunit=km&maxresults=50/);
  });
});

test('Open Charge Map: upstream failure bodies are not forwarded', async () => {
  await withFetch(async () => new Response('internal stack trace', { status: 500 }), async () => {
    const res = await openChargePoi(u('/api/opencharge-poi?latitude=10&longitude=76'), ENV);
    assert.equal(res.status, 500);
    assert.ok(!(await res.text()).includes('stack trace'));
  });
});

// ---------------------------------------------------------------- Valhalla

const ROUTE = { locations: [{ lat: 10, lon: 76 }, { lat: 10.1, lon: 76.1 }], costing: 'auto', units: 'kilometers' };
const postJson = (obj) => new Request('https://example.com/api/valhalla-route', { method: 'POST', body: typeof obj === 'string' ? obj : JSON.stringify(obj) });

test('valhalla: accepts exactly what the app sends (route, alternates, exclude polygon, height, trace_attributes)', () => {
  assert.equal(validateValhallaBody('route', ROUTE), null);
  assert.equal(validateValhallaBody('route', { ...ROUTE, alternates: 2, costing_options: { auto: { use_ferry: 0, service_penalty: 90, service_factor: 1.4, alley_factor: 1.4, use_highways: 0, toll_booth_penalty: 43200 } } }), null);
  assert.equal(validateValhallaBody('route', { ...ROUTE, exclude_polygons: [[[76, 10], [76.1, 10], [76.1, 10.1], [76, 10]]] }), null);
  assert.equal(validateValhallaBody('route', { ...ROUTE, locations: [{ lat: 10, lon: 76, heading: 90, heading_tolerance: 45 }, { lat: 11, lon: 77 }] }), null);
  const shape = Array.from({ length: 500 }, (_, i) => ({ lat: 10 + i * 1e-4, lon: 76 }));
  assert.equal(validateValhallaBody('height', { range: true, shape }), null);
  assert.equal(validateValhallaBody('trace_attributes', { shape, shape_match: 'edge_walk', costing: 'auto' }), null);
});

test('valhalla: rejects oversized, malformed and unknown requests', () => {
  assert.ok(validateValhallaBody('route', { ...ROUTE, locations: [{ lat: 10, lon: 76 }] }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, locations: Array.from({ length: VALHALLA_LIMITS.MAX_LOCATIONS + 1 }, () => ({ lat: 1, lon: 1 })) }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, locations: [{ lat: 'x', lon: 1 }, { lat: 1, lon: 1 }] }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, locations: [{ lat: 95, lon: 1 }, { lat: 1, lon: 1 }] }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, costing: 'truck_with_a_huge_trailer' }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, alternates: 50 }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, exclude_polygons: [[['a', 'b']]] }));
  assert.ok(validateValhallaBody('height', { range: true, shape: Array.from({ length: VALHALLA_LIMITS.MAX_SHAPE_POINTS + 1 }, () => ({ lat: 1, lon: 1 })) }));
  assert.ok(validateValhallaBody('height', { shape: [] }));
  assert.ok(validateValhallaBody('isochrone', ROUTE), 'unknown action');
  assert.ok(validateValhallaBody('route', null));
  assert.ok(validateValhallaBody('route', [ROUTE]));
  assert.ok(validateValhallaBody('route', { ...ROUTE, verbose: true }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, filters: { action: 'exclude', attributes: ['toll'] } }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, costing_options: { auto: { use_ferry: 0, shortest: true } } }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, costing_options: { auto: { toll_booth_penalty: 1e12 } } }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, locations: [{ lat: 10, lon: 76, name: '<script>' }, { lat: 11, lon: 77 }] }));
  assert.ok(validateValhallaBody('route', { ...ROUTE, exclude_polygons: [[[1000, 10], [76, 10], [76, 11]]] }));
  assert.ok(validateValhallaBody('trace_attributes', { shape: [{ lat: 10, lon: 76 }, { lat: 11, lon: 77 }], shape_match: 'map_snap', costing: 'auto' }));
});

test('valhalla proxy: 501 unset, 405 non-POST, 400 bad JSON, 413 too large — none reach the upstream server', async () => {
  await withFetch(ok(), async (calls) => {
    assert.equal((await valhallaProxy('route', postJson(ROUTE), {})).status, 501);
    assert.equal((await valhallaProxy('route', new Request('https://example.com/x', { method: 'GET' }), ENV)).status, 405);
    assert.equal((await valhallaProxy('route', postJson('not json'), ENV)).status, 400);
    assert.equal((await valhallaProxy('route', postJson({ ...ROUTE, costing: 'nope' }), ENV)).status, 400);
    const huge = JSON.stringify({ ...ROUTE, pad: 'x'.repeat(VALHALLA_LIMITS.MAX_BODY_BYTES) });
    assert.equal((await valhallaProxy('route', postJson(huge), ENV)).status, 413);
    assert.equal(calls.length, 0);
  });
});

test('valhalla proxy: a chunked body (no Content-Length) over the limit is cut off, not buffered whole', async () => {
  const big = new Uint8Array(VALHALLA_LIMITS.MAX_BODY_BYTES * 3).fill(120);
  const stream = new ReadableStream({ start(c) { c.enqueue(big.slice(0, 50000)); c.enqueue(big.slice(50000, 100000)); c.enqueue(big.slice(100000)); c.close(); } });
  const req = new Request('https://example.com/api/valhalla-route', { method: 'POST', body: stream, duplex: 'half' });
  await withFetch(ok(), async (calls) => {
    assert.equal((await valhallaProxy('route', req, ENV)).status, 413);
    assert.equal(calls.length, 0);
  });
});

test('valhalla proxy: forwards only the sanitized body, and refuses a non-http upstream base without fetching', async () => {
  await withFetch(ok('{"trip":{}}'), async (calls) => {
    const res = await valhallaProxy('route', postJson({ ...ROUTE, verbose: true, id: 'leak' }), ENV);
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  });
  await withFetch(ok('{"trip":{}}'), async (calls) => {
    const sent = { ...ROUTE, costing_options: { auto: { use_ferry: 0, service_penalty: 90 } } };
    const res = await valhallaProxy('route', postJson(sent), ENV);
    assert.equal(res.status, 200);
    assert.equal(calls[0].url, 'https://valhalla.internal/route');
    assert.deepEqual(JSON.parse(calls[0].init.body), prepareValhallaBody('route', sent).body);
    assert.ok(!calls[0].init.body.includes('verbose'));
  });
  await withFetch(ok(), async (calls) => {
    assert.equal((await valhallaProxy('route', postJson(ROUTE), { SELF_HOSTED_VALHALLA_URL: 'file:///etc/passwd' })).status, 500);
    assert.equal((await valhallaProxy('route', postJson(ROUTE), { SELF_HOSTED_VALHALLA_URL: 'https://user:pw@valhalla.internal' })).status, 500);
    assert.equal(calls.length, 0);
  });
  assert.equal(valhallaUpstream('https://valhalla.internal/prefix?token=secret', 'route'), 'https://valhalla.internal/prefix/route');
});

test('valhalla proxy: forwards a valid request with a timeout; passes 4xx through, hides 5xx details', async () => {
  await withFetch(ok('{"trip":{}}'), async (calls) => {
    const res = await valhallaProxy('route', postJson(ROUTE), ENV);
    assert.equal(res.status, 200);
    assert.equal(calls[0].url, 'https://valhalla.internal/route');
    assert.ok(calls[0].init.signal);
  });
  await withFetch(async () => new Response('{"error":"No path could be found"}', { status: 400 }), async () => {
    const res = await valhallaProxy('route', postJson(ROUTE), ENV);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /No path could be found/);
  });
  await withFetch(async () => new Response('java.lang.NullPointerException at ...', { status: 500 }), async () => {
    const res = await valhallaProxy('route', postJson(ROUTE), ENV);
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes('NullPointer'));
  });
});

// ---------------------------------------------------------------- flights

test('flights: radius is whole nautical miles, upstream gets the gridded point, polar latitudes stay finite, logs have no coordinates', async () => {
  const logged = [];
  const origError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    await withFetch(ok('{"ac":[]}'), async (calls) => {
      await nearbyFlights(u('/api/flights?lat=9.96691&lon=76.24318&radiusNm=5.0007'), {});
      assert.equal(calls.length, 1);
      assert.match(calls[0].url, /\/point\/9\.96\/76\.24\/5$/);
    });
    // Everything fails: all three sources are tried (the OpenSky bbox must not contain NaN/Infinity) and logged.
    await withFetch(async () => new Response('x', { status: 500 }), async (calls) => {
      await nearbyFlights(u('/api/flights?lat=90&lon=10&radiusNm=100'), {});
      assert.ok(calls.length >= 3);
      assert.ok(calls.every((c) => !/Infinity|NaN/.test(c.url)), 'no non-finite number in any upstream URL');
    });
  } finally { console.error = origError; }
  assert.ok(logged.length > 0);
  assert.ok(logged.every((l) => !/\b9\.96|76\.24|\b90\b.*\b10\b/.test(l)), `coordinates leaked into logs: ${logged.join(' | ')}`);
});
