import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMapsUrl } from '../lib/resolve-maps-url.js';

// resolveMapsUrl calls the global fetch() directly (no injection point — it's
// a Cloudflare Worker module, not written for testability), so these tests
// swap globalThis.fetch out for the duration of each test and restore it
// afterwards, rather than changing the module itself.
function withMockedFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => { globalThis.fetch = original; });
}

test('rejects a request with no ?url= param', async () => {
  const res = await resolveMapsUrl(new URL('https://example.com/api/resolve-maps-url'));
  assert.equal(res.status, 400);
});

test('rejects a ?url= that is not a valid URL at all', async () => {
  const res = await resolveMapsUrl(new URL('https://example.com/api/resolve-maps-url?url=not%20a%20url'));
  assert.equal(res.status, 400);
});

test('rejects credentials and non-default ports before ever calling fetch', async () => {
  let fetchCalled = false;
  await withMockedFetch(
    async () => { fetchCalled = true; throw new Error('should not be called'); },
    async () => {
      for (const target of [
        'https://user:pw@maps.google.com/maps/@10,76,15z',
        'https://maps.google.com:8443/maps/@10,76,15z',
        'https://maps.google.com@127.0.0.1/maps',
        'http://169.254.169.254/',
      ]) {
        const res = await resolveMapsUrl(new URL(`https://example.com/api/resolve-maps-url?url=${encodeURIComponent(target)}`));
        assert.equal(res.status, 400, target);
      }
    },
  );
  assert.equal(fetchCalled, false);
});

test('rejects a ?url= host that is not on the allow-list, before ever calling fetch', async () => {
  let fetchCalled = false;
  await withMockedFetch(
    async () => { fetchCalled = true; throw new Error('should not be called'); },
    async () => {
      const res = await resolveMapsUrl(new URL('https://example.com/api/resolve-maps-url?url=https://evil.example.com/steal'));
      assert.equal(res.status, 400);
    },
  );
  assert.equal(fetchCalled, false);
});

// Redirects are now followed by hand, hop by hop, so the mock models a real redirect chain: each requested URL either
// answers 302 with a Location, or is a final page. `requested` records every URL the Worker actually fetched.
function redirectChain(hops, final = []) {
  const requested = [];
  const impl = async (url) => {
    requested.push(String(url));
    const next = hops[String(url)];
    if (next) return { status: 302, headers: new Headers({ location: next }), body: null };
    return { status: 200, headers: new Headers(), body: null };
  };
  return { impl, requested, final };
}
const resolveVia = (short) => resolveMapsUrl(new URL(`https://example.com/api/resolve-maps-url?url=${encodeURIComponent(short)}`));

test('a legit redirect to an allow-listed host resolves successfully', async () => {
  const chain = redirectChain({ 'https://maps.app.goo.gl/abc123': 'https://maps.google.com/maps/place/Somewhere/@10.0,76.3,15z' });
  await withMockedFetch(chain.impl, async () => {
    const res = await resolveVia('https://maps.app.goo.gl/abc123');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).resolvedUrl, 'https://maps.google.com/maps/place/Somewhere/@10.0,76.3,15z');
  });
});

test('a multi-hop chain through allow-listed hosts resolves, and relative Location headers are honoured', async () => {
  const chain = redirectChain({
    'https://maps.app.goo.gl/abc123': 'https://goo.gl/maps/xyz',
    'https://goo.gl/maps/xyz': '/maps/place/Somewhere/@10.0,76.3,15z',
  });
  await withMockedFetch(chain.impl, async () => {
    const res = await resolveVia('https://maps.app.goo.gl/abc123');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).resolvedUrl, 'https://goo.gl/maps/place/Somewhere/@10.0,76.3,15z');
  });
});

test('a hijacked short link redirecting off the allow-list is rejected with 502 WITHOUT the Worker ever requesting the off-list host', async () => {
  const chain = redirectChain({ 'https://maps.app.goo.gl/abc123': 'https://evil.example.com/phishing' });
  await withMockedFetch(chain.impl, async () => {
    const res = await resolveVia('https://maps.app.goo.gl/abc123');
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes('evil.example.com'), 'the off-list URL must not leak into the response');
  });
  assert.deepEqual(chain.requested, ['https://maps.app.goo.gl/abc123'], 'the off-list host must never be fetched');
});

test('an off-list host in the MIDDLE of a chain is never requested either', async () => {
  const chain = redirectChain({
    'https://maps.app.goo.gl/abc123': 'https://evil.example.com/hop',
    'https://evil.example.com/hop': 'https://maps.google.com/maps/@10,76,15z',
  });
  await withMockedFetch(chain.impl, async () => {
    assert.equal((await resolveVia('https://maps.app.goo.gl/abc123')).status, 502);
  });
  assert.ok(!chain.requested.some((u) => u.includes('evil.example.com')));
});

test('a redirect loop is cut off after a few hops instead of fetching forever', async () => {
  const chain = redirectChain({ 'https://goo.gl/a': 'https://goo.gl/b', 'https://goo.gl/b': 'https://goo.gl/a' });
  await withMockedFetch(chain.impl, async () => {
    assert.equal((await resolveVia('https://goo.gl/a')).status, 502);
  });
  assert.ok(chain.requested.length <= 7, `made ${chain.requested.length} requests`);
});

test('every hop is fetched with redirect:manual and a timeout signal', async () => {
  const seen = [];
  await withMockedFetch(async (url, init) => { seen.push(init); return { status: 200, headers: new Headers(), body: null }; }, async () => {
    await resolveVia('https://maps.app.goo.gl/abc123');
  });
  assert.equal(seen[0].redirect, 'manual');
  assert.ok(seen[0].signal, 'a timeout signal must be passed');
});

test('look-alike hosts are not treated as Google when unwrapping a "sorry" page', async () => {
  const evilSorry = 'https://evilgoogle.com/sorry/index?continue=https://maps.google.com/maps/place/Somewhere/@10,76,15z';
  const chain = redirectChain({ 'https://goo.gl/a': evilSorry });
  await withMockedFetch(chain.impl, async () => {
    // evilgoogle.com is not allow-listed, so the hop itself is refused.
    assert.equal((await resolveVia('https://goo.gl/a')).status, 502);
  });
});

test('Google\'s "sorry" interstitial is unwrapped via its own continue= param when that param is allow-listed', async () => {
  const chain = redirectChain({
    'https://maps.app.goo.gl/abc123': 'https://www.google.com/sorry/index?continue=https://maps.google.com/maps/place/Somewhere/@10.0,76.3,15z&q=EgQ',
  });
  await withMockedFetch(chain.impl, async () => {
    const res = await resolveVia('https://maps.app.goo.gl/abc123');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).resolvedUrl, 'https://maps.google.com/maps/place/Somewhere/@10.0,76.3,15z');
  });
});

test('a "sorry" interstitial whose continue= param points off the allow-list falls back to the interstitial\'s own (allow-listed) URL, never the untrusted continue= target', async () => {
  const sorryPageUrl = 'https://www.google.com/sorry/index?continue=https://evil.example.com/steal&q=EgQ';
  const chain = redirectChain({ 'https://maps.app.goo.gl/abc123': sorryPageUrl });
  await withMockedFetch(chain.impl, async () => {
    const res = await resolveVia('https://maps.app.goo.gl/abc123');
    // www.google.com (the interstitial's own host) IS allow-listed, so this succeeds — but resolvedUrl must be the
    // interstitial page itself, not the unvalidated evil.example.com continue= target.
    assert.equal(res.status, 200);
    assert.equal((await res.json()).resolvedUrl, sorryPageUrl);
  });
  // The evil host appears only inside the sorry page's query string; it must never be a host the Worker contacts.
  assert.ok(!chain.requested.some((u) => new URL(u).hostname === 'evil.example.com'));
});

test('fetch itself throwing (network failure) surfaces as a 502, not an unhandled rejection', async () => {
  await withMockedFetch(async () => { throw new Error('network down'); }, async () => {
    assert.equal((await resolveVia('https://maps.app.goo.gl/abc123')).status, 502);
  });
});

test('response includes permissive CORS header on every path (needed for the Capacitor Android shell)', async () => {
  const res = await resolveMapsUrl(new URL('https://example.com/api/resolve-maps-url'));
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
