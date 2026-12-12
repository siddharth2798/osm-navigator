# Self-hosting & configuration

## Running it locally

No build step. Clone or copy the folder, serve it as static files:

```
python3 -m http.server 8080
# then open http://localhost:8080/index.html
```

`app.js` is loaded as an ES module, so `file://` won't work — it has to be served over `http://` or `https://`.

## Running the tests

`npm test` runs a Node-native (`node:test`) unit suite against `lib/*.js` — the pure logic and Cloudflare-Worker-side proxy modules extracted out of `app.js` so they're testable without a browser — plus guards for deployment mistakes (what `.assetsignore` must exclude, the service worker's precache list and hash). It needs Node 22.13+ (the API tests run the real SQL on Node's built-in `node:sqlite`). No other dependencies. GitHub Actions runs it before every release build. There's no browser/UI test layer — manually verify in a real browser after any change, per "Running it locally" above.

## Configuring your own services

Every URL and tunable lives at the top of **`config.js`**, each commented with what it does — that file, not this doc, is the source of truth.

- **`GEOCODE_COUNTRY_CODES`** defaults to `'in'` (India) — change this before using the app anywhere else. It's a hard filter passed to Nominatim, not a ranking preference. Set your own ISO code(s), or `''` for worldwide search.
- **`NOMINATIM_URL`** — the public default has a hard 1 req/sec limit ([usage policy](https://operations.osmfoundation.org/policies/nominatim/)). Self-hosting means importing an OSM extract yourself ([install docs](https://nominatim.org/release-docs/latest/admin/Installation/)).
- **`VALHALLA_URL`** — the public default is a [shared demo server](https://valhalla.github.io/demos/routing/), not an SLA-backed API. Self-hosting means building a routing graph from an OSM extract. Worth knowing on the public default: a single Kochi transit plan searches multiple itinerary candidates (see "Multiple itinerary alternatives" in `docs/KOCHI_TRANSIT.md`) and can issue roughly 6-9 real Valhalla requests per plan, more than drive/walk mode — deduped from a naive ~12 by `cachedDriveOrWalkLeg`.
- **`USE_SELF_HOSTED_VALHALLA`** — true by default but harmless alone: the real gate is `SELF_HOSTED_VALHALLA_URL`, which lives **only** as a Cloudflare secret, never in `config.js`. Set it via `wrangler secret put SELF_HOSTED_VALHALLA_URL` (plain Worker) or your Pages project's Settings → Environment variables. The app calls this deployment's own `/api/valhalla-route`/`/api/valhalla-height`/`/api/valhalla-trace_attributes` (`lib/valhalla-proxy.js`); if the secret isn't set, those return `501` and it falls back to `VALHALLA_URL`. The in-app **Settings → Self-hosted Valhalla** toggle overrides this per device. `SELF_HOSTED_VALHALLA_COVERAGE_BBOX` stays in `config.js` but defaults to the maintainer's own extract coverage (greater Kochi) — change it (or set `null`) before relying on this elsewhere, or your instance will never get tried.
- **`MAPILLARY_ACCESS_TOKEN`** — optional; leave empty to disable street-level imagery.
- **`KOCHI_TRANSIT_ENABLED`** — on by default; bundled Kochi Metro + Kochi Water Metro routing, no self-hosted service needed at all (real station/schedule data ships in `vendor/kochi-metro.json`/`vendor/kochi-water-metro.json` — see `docs/KOCHI_TRANSIT.md`). Set to `false` if you don't want this Kochi-specific feature on your own deployment. `KOCHI_TRANSFER_MAX_M` (same file) tunes how close a metro station and a water-metro jetty need to be to count as a real transfer point for the combined-itinerary search — purely coordinate-based, not tied to any specific station name.
- **`OTP2_URL`** — optional, for a self-hosted OpenTripPlanner 2 instance covering a **different** city's transit (Kochi doesn't need this — see `docs/KOCHI_TRANSIT.md` for why). Leave empty if `KOCHI_TRANSIT_ENABLED` is all you need; with both unset, the transit mode toggle never appears.
- **`OPENCHARGEMAP_ENABLED`** — same pattern as Valhalla: the real gate is a free [Open Charge Map API key](https://openchargemap.org/site/develop/api) set as a Cloudflare secret (`OPENCHARGEMAP_API_KEY`), never in `config.js`. Missing secret → `/api/opencharge-poi` returns `501` and EV search falls back to plain OSM search, no error shown. Needs a Worker/Pages deployment — no server hop on plain static hosting. "Status" is Open Charge Map's own community-maintained flag either way, not live occupancy — no data source accessible to a personal project has that (real-time occupancy sits behind OCPI, which needs a registered business relationship per network).
- **`WEATHER_ENABLED`** — `false` disables the weather badge (no Open-Meteo calls at all).
- **`TOMTOM_FEATURES_ENABLED`** — optional, same pattern as Valhalla/Open Charge Map: gates two independent features — live traffic (route comparison at planning time plus in-drive check-ins, TomTom Flow Segment Data, 20K free requests/month — see `TRAFFIC_*` in `config.js`) and a Places Search fallback for category searches that come back empty from Nominatim (5K–10K free requests/month). Planning-time comparison samples every alternate shown, so a trip with several options can use a noticeable slice of the free tier — a short-lived cache (`TRAFFIC_CACHE_TTL_MS`/`TRAFFIC_CACHE_GRID_DECIMALS`) collapses repeat nearby queries into one call. If the fastest option is congested somewhere Valhalla's alternates don't route around, planning also tries forcing a detour via `exclude_polygons` (see `TRAFFIC_DETOUR_BUFFER_M`) and adds an "Avoids traffic" card if that's genuinely faster. The real key lives only as a Cloudflare secret (`TOMTOM_API_KEY`, read server-side by `lib/tomtom-traffic-proxy.js`/`lib/tomtom-places-proxy.js`). Get a free key at [developer.tomtom.com](https://developer.tomtom.com), set it as that secret, deploy, then flip this flag to `true`. Leave `false` to disable both features. The in-app **Settings → TomTom live traffic** toggle overrides this per device, but does nothing if the secret isn't set. Works on both deployment paths — shared between `worker.js` and `functions/api/traffic.js`/`functions/api/places.js` (Cloudflare Pages).
- **`RESOLVE_MAPS_URL_BASE`** — only matters for the [Android shell](ANDROID.md): point it at your own deployment's origin before `npm run cap:sync`. Ignored on the web.

Changing `MAP_STYLE_URL` to a self-hosted tile server? Also update `TILE_HOSTS` at the top of `sw.js` — the service worker can't import `config.js`.

## Deploying

Static files, so GitHub Pages, Cloudflare Pages, or a Cloudflare Worker with static assets all work.

### Quick start — Cloudflare Worker (what this project itself uses)

The only path that gets the Google Maps link resolver working with zero manual config:

1. [Sign up for a free Cloudflare account](https://dash.cloudflare.com/sign-up) if you don't have one.
2. `npm install -g wrangler` then `wrangler login`.
3. Clone this repo and, from its root, run `wrangler deploy`. First run creates a new Worker.
4. Open the printed `https://<name>.<subdomain>.workers.dev` URL — that's your live app.
5. **Set `GEOCODE_COUNTRY_CODES` in `config.js` to your own country** before relying on search.
6. Optional: add a custom domain from the Cloudflare dashboard's Workers & Pages → Settings → Domains & Routes.

Redeploy with `wrangler deploy` again — **`wrangler.jsonc`'s `"name"` must keep matching the Worker's dashboard name** for this to update the same Worker instead of creating a new one.

### Other things worth knowing

- **`_headers`** (honored by Cloudflare Pages and Workers static assets) sets cache-control so app files revalidate instead of going stale, plus baseline security headers (CSP, X-Frame-Options). GitHub Pages doesn't support this file.
- **Service worker versioning is automatic**: `SHELL_BUILD` in `sw.js` is a hash of every file the service worker precaches, and the shell cache is named after it, so a returning visitor fetches the new version whenever any of those files changed. After editing `index.html`, `app.js`, `style.css`, a `lib/` module or any other precached file, run `npm run sw:hash` (`npm test` fails with that instruction if you forget). The page also reloads itself once when an update lands, but only at the very start of a visit and never during a trip. Adding a new module that `app.js` imports? Add it to `SHELL_FILES` in `sw.js` too — a test checks this. The offline tile cache is separate and never purged this way — see [Troubleshooting](TROUBLESHOOTING.md).
- **Resolving a `maps.app.goo.gl` short link needs a small server-side hop** — a browser can't read a cross-origin redirect's target itself. Supported on both a plain Worker (`worker.js`) and Cloudflare Pages (`functions/api/resolve-maps-url.js`), sharing logic in `lib/resolve-maps-url.js`. Not available on GitHub Pages — full `google.com/maps` links still work everywhere since those already carry coordinates.
- **EV charging details need the same server-side hop**, for a different reason: keeping the Open Charge Map API key out of `config.js` rather than a CORS limitation. Same dual Worker/Pages support (`lib/opencharge-poi.js`), same GitHub Pages limitation.
- **Self-hosted Valhalla uses the same pattern** to keep a personal routing server's address out of `config.js` (`lib/valhalla-proxy.js`, `/api/valhalla-route`, `/api/valhalla-height`, `/api/valhalla-trace_attributes`) — falls straight through to `VALHALLA_URL` on GitHub Pages, since there's no server-side hop available there.
- **Secret spot collections need a database**, unlike everything above: a Cloudflare D1 binding named `DB` on the Worker (Worker deployment only — not wired for Pages Functions or GitHub Pages). Optional; see [docs/SPOT_COLLECTIONS.md](SPOT_COLLECTIONS.md) for setup. Without the binding `/api/spots/*` answers 501 and the feature stays invisible.
- **Kochi Metro + Kochi Water Metro routing needs no server-side hop at all** — the real station/schedule data ships as plain static JSON (`vendor/kochi-metro.json`, `vendor/kochi-water-metro.json`), works identically on GitHub Pages, Cloudflare Pages, or a plain Worker. See [docs/KOCHI_TRANSIT.md](KOCHI_TRANSIT.md).

## Data freshness (OSM updates)

No update/fetch script here — freshness is entirely a property of whichever services `config.js` points at:

- **Map tiles**: OpenFreeMap rebuilds on its own schedule; self-hosted tiles need re-running your own tile-builder against a newer extract.
- **Geocoding**: the public Nominatim instance applies OSM's edit-replication feed (new edits typically appear within hours); a self-hosted instance can do the same via `nominatim replication`.
- **Routing/transit**: Valhalla and OpenTripPlanner build a static graph at setup time and do **not** auto-update — self-hosting either means your own cron job to rebuild periodically. Kochi Metro/Water Metro data is a bundled JSON snapshot instead — rerun `scripts/build-kochi-metro-data.mjs`/`build-water-metro-data.mjs` and commit the result to pick up any changes (see [docs/KOCHI_TRANSIT.md](KOCHI_TRANSIT.md)).
- **Mapillary** imagery is close to real-time (contributor-uploaded).
