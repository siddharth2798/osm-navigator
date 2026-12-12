// A Map that cannot grow without limit: the in-memory caches (geocoding, category search, weather, routes) were keyed on
// every distinct query for the whole life of the page, so a long session kept every result it had ever fetched.

/**
 * Sets `key` on `map`, first evicting the oldest entries so it never holds more than `max`. A Map iterates in insertion
 * order, so the first key is the oldest; re-setting an existing key moves it to the back, which makes this an LRU-ish
 * policy for entries that keep being refreshed.
 */
export function setBounded(map, key, value, max) {
  if (map.has(key)) map.delete(key); // refresh: becomes the newest
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
  return map;
}
