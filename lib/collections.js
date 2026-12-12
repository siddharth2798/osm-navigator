// Secret spot collections — pure helpers shared by the browser (app.js) and the Worker (lib/spots-api.js).
// A "collection" is a themed set of community-added spots (food, viewpoints, ...) unlocked by a keyword typed
// into the search bar. No DOM, no fetch — everything here runs in plain Node for tests.

export const SPOT_LIMITS = Object.freeze({
  NAME_MAX: 80,
  NOTE_MAX: 500,
  URL_MAX: 300,
});

// Splits on "near" so "<keyword> near <place>" works; a keyword may itself contain spaces.
const NEAR_SPLIT = /\s+near\s+/gi;

/** Lowercases, trims and collapses whitespace so "  Secret   Eats " and "secret eats" are the same keyword. */
export function normalizeKeyword(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Salted hash of a keyword. The salt is per collection, so identical keywords on two collections differ. */
export function hashKeyword(keyword, salt) {
  return sha256Hex(`${salt}:${normalizeKeyword(keyword)}`);
}

/**
 * Every way the query could be read as "<keyword>" or "<keyword> near <place>".
 * The whole query is always candidate #1; each " near " then yields a further split.
 */
export function keywordCandidates(query) {
  const text = String(query ?? '').trim();
  const candidates = [{ keyword: text, place: null }];
  for (const match of text.matchAll(NEAR_SPLIT)) {
    const keyword = text.slice(0, match.index).trim();
    const place = text.slice(match.index + match[0].length).trim();
    if (keyword && place) candidates.push({ keyword, place });
  }
  return candidates;
}

/**
 * Checks a search query against the public manifest ([{id, salt, hash}]) without contacting the server.
 * Returns { id, keyword, place } for the first collection whose keyword matches, otherwise null.
 */
export async function matchCollection(query, manifest) {
  if (!Array.isArray(manifest) || manifest.length === 0) return null;
  const candidates = keywordCandidates(query).filter((c) => normalizeKeyword(c.keyword).length > 0);
  for (const candidate of candidates) {
    for (const entry of manifest) {
      if (!entry || !entry.salt || !entry.hash) continue;
      if (await hashKeyword(candidate.keyword, entry.salt) === entry.hash) {
        return { id: entry.id, keyword: normalizeKeyword(candidate.keyword), place: candidate.place };
      }
    }
  }
  return null;
}

/** Constant-time-ish string compare for hex digests. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Control characters (C0, DEL, C1) and line/paragraph separators become spaces; invisible formatting characters are
// dropped outright — zero-width spaces/joiners, soft hyphen, word joiner, BOM, and the bidi embedding/override/isolate
// marks that can make a name render as something else (U+202E reverses what follows it).
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE_CHARS = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** Cleans free text from a user: no control or invisible/bidi characters, single spaces, trimmed. */
export function cleanSpotText(value) {
  return String(value ?? '').replace(CONTROL_CHARS, ' ').replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').trim();
}

/** A spot name is also NFKC-normalised, so look-alike forms (full-width letters, ligatures) can't fake a different name. */
export function cleanSpotName(value) {
  return cleanSpotText(String(value ?? '').normalize('NFKC'));
}

/** A real coordinate or NaN. `Number(null)`, `Number('')`, `Number([])` and `Number(false)` are all 0, which would
 * silently drop a spot at (0, 0) — only a number, or non-empty numeric text, counts. */
function toCoordinate(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

/** The link in canonical form (`new URL().href`) if it is an http(s) URL without embedded credentials, otherwise null. */
function normalizeHttpUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null; // https://user:pw@host/ is a classic way to disguise the real host
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Validates and normalises a new-spot draft (used by the add form and again by the server).
 * `categoryIds` is the collection's allowed category ids; an empty list accepts none.
 * Returns { ok: true, value } or { ok: false, error }.
 */
export function validateSpotDraft(draft, categoryIds = []) {
  if (!draft || typeof draft !== 'object') return { ok: false, error: 'Missing spot details.' };

  const name = cleanSpotName(draft.name);
  if (!name) return { ok: false, error: 'Give the spot a name.' };
  if (name.length > SPOT_LIMITS.NAME_MAX) return { ok: false, error: `Name must be ${SPOT_LIMITS.NAME_MAX} characters or fewer.` };

  const lat = toCoordinate(draft.lat);
  const lon = toCoordinate(draft.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { ok: false, error: 'Pick a valid location on the map.' };
  }

  const category = String(draft.category ?? '');
  if (!categoryIds.includes(category)) return { ok: false, error: 'Pick a type.' };

  const note = cleanSpotText(draft.note);
  if (note.length > SPOT_LIMITS.NOTE_MAX) return { ok: false, error: `Note must be ${SPOT_LIMITS.NOTE_MAX} characters or fewer.` };

  let url = String(draft.url ?? '').trim();
  if (url) {
    if (url.length > SPOT_LIMITS.URL_MAX) return { ok: false, error: 'That link is too long.' };
    url = normalizeHttpUrl(url);
    if (!url) return { ok: false, error: 'Links must be http:// or https:// addresses, without a username or password.' };
    if (url.length > SPOT_LIMITS.URL_MAX) return { ok: false, error: 'That link is too long.' };
  }

  return { ok: true, value: { name, lat, lon, category, note, url } };
}

/** Link to the spot's Google Maps page. Built here, never taken from user input. */
export function googleMapsSpotUrl(name, lat, lon) {
  const query = `${name} ${Number(lat).toFixed(6)},${Number(lon).toFixed(6)}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** Great-circle distance in metres. */
export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Parses "w,s,e,n" into numbers, or null when malformed, inverted or outside the world. The default span cap is the
 * whole globe: the response size is bounded by the API's result limit, not by how wide the box is. */
export function parseBbox(text, maxSpanDeg = 360) {
  const parts = String(text ?? '').split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [w, s, e, n] = parts;
  if (s < -90 || n > 90 || w < -180 || e > 180 || s >= n || w >= e) return null;
  if (n - s > maxSpanDeg || e - w > maxSpanDeg) return null;
  return { w, s, e, n };
}

export const DEFAULT_COLLECTION_COLOR = '#e8590c';

/** A collection colour is written into SVG attributes and `style` properties, so only a plain hex colour gets through. */
export function safeColor(value, fallback = DEFAULT_COLLECTION_COLOR) {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? value : fallback;
}

/** Parses "lat,lon" into numbers, or null when malformed or out of range. */
export function parseLatLon(text) {
  const parts = String(text ?? '').split(',').map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) return null;
  const [lat, lon] = parts;
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** A square bbox string ("w,s,e,n") of the given half-size in degrees around a point. */
export function bboxAround(lat, lon, halfDeg = 0.05) {
  return [lon - halfDeg, lat - halfDeg, lon + halfDeg, lat + halfDeg].map((n) => +n.toFixed(6)).join(',');
}

/**
 * The part of an IP address that identifies one network for rate limiting: the whole address for IPv4, the /64 prefix
 * for IPv6. A single IPv6 subscriber usually controls a whole /64 (2^64 addresses), so hashing the full address would
 * give one person unlimited "different" identities.
 */
export function rateLimitIdentity(ip) {
  const text = String(ip ?? '').trim().toLowerCase().split('%')[0]; // drop a zone id such as fe80::1%en0
  if (!text.includes(':')) return text || 'unknown';
  // IPv4-mapped (::ffff:1.2.3.4) is really an IPv4 address.
  const mapped = text.match(/^(?:0*:)*:ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];

  const [head, tail = ''] = text.split('::');
  const toGroups = (part) => (part ? part.split(':') : []);
  const headGroups = toGroups(head);
  const tailGroups = text.includes('::') ? toGroups(tail) : [];
  const fill = text.includes('::') ? Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0') : [];
  const groups = [...headGroups, ...fill, ...tailGroups];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return text; // not a recognisable IPv6 address
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
