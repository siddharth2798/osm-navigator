# Privacy

- **No accounts, no sync, no analytics, no telemetry, no tracking scripts, and by default no server-side database.** There's no infrastructure of mine for that data to even go to. (The only exception is the opt-in secret-collections feature described below, which is off unless a deployment sets up a database.)
- **Everything personal to you lives only in your own browser or phone** — see [What is stored on your device](#what-is-stored-on-your-device). Clearing the site's data deletes all of it, permanently. The Android app also has Android's cloud backup turned off, so none of it is copied to your Google account or to a new phone.
- None of the outside services below is enforced against *itself* — a public Nominatim/Valhalla/tile instance run by someone else can log requests like any other web request. [Self-host your own](SETUP.md) if that matters to you.

## What leaves your device, and to whom

Only when the feature is used. "This app's Worker" is the small Cloudflare Worker this app is served from; in the Android app it is the Worker at `RESOLVE_MAPS_URL_BASE` in `config.js` (the maintainer's, by default), because the Android app has no server of its own to call.

| What you do | What is sent | To whom |
|---|---|---|
| Type in the search box | The text you typed, as you type (after a short pause), plus a search area around you or the map for category searches | **Nominatim** (`NOMINATIM_URL`, the public OpenStreetMap server by default) |
| Long-press the map | The coordinates you pressed | **Nominatim** (reverse geocoding) |
| Plan or reroute a trip, see an elevation, speed-limit or traffic-signal profile | The route's waypoints or its shape (the points along it) | **Valhalla**. The public `VALHALLA_URL` (`valhalla1.openstreetmap.de` by default) — unless every waypoint is inside the self-hosted coverage area and `USE_SELF_HOSTED_VALHALLA` is on, in which case it goes through this app's Worker to the maintainer's own Valhalla server |
| Plan a transit trip in an area with OpenTripPlanner configured | The start and end points | **OpenTripPlanner** (`OTP2_URL`, empty by default) |
| View the map | Which map tiles you are looking at (so, roughly where) | Your tile host (OpenFreeMap by default). With the satellite layer on, also **Esri / ArcGIS** (`server.arcgisonline.com`) |
| Open the app | Nothing about you on purpose — but loading the page fetches MapLibre and Turf from **unpkg.com**, which (like any host) sees your IP address and browser | **unpkg.com** |
| See the weather badge (`WEATHER_ENABLED`) | Your position rounded to about 1 km | **Open-Meteo** |
| Search for EV chargers (`OPENCHARGEMAP_ENABLED`, needs a key on the deployment) | The search position | This app's Worker, which forwards it to **Open Charge Map** with the deployment's API key |
| Use TomTom traffic or places (`TOMTOM_FEATURES_ENABLED`, **off** by default) | Your position, or points along your route | This app's Worker, which forwards it to **TomTom** with the deployment's API key |
| Paste or share a Google Maps link | That link | This app's Worker, which follows the link's redirects to read the place's coordinates (only Google addresses are followed) |
| Street-level imagery (`MAPILLARY_ACCESS_TOKEN`, off unless you set a token) | The area you tap | **Mapillary** |

The Worker rounds coordinates before passing them to TomTom and Open Charge Map, caches the answers briefly so repeated lookups are not sent again, and writes only an error status — never your position — to its logs.

**Location.** The app asks for your location. On opening it shows a "you are here" dot using a coarse, low-power location; that stops while the app is in the background. Real navigation uses precise GPS and keeps running in the background (that is its job), and ends when the trip ends.

## One optional exception: secret spot collections

([Details](SPOT_COLLECTIONS.md).) Only on a deployment whose owner has bound a D1 database, and only after you type a collection's keyword. Then: the keyword you typed and the map area you're viewing → this app's own Worker; and anything you add (a name, a note, an optional link, a location) is stored in the owner's database and visible to everyone who knows the keyword. To limit abuse, the Worker keeps a hash of your network address (your IPv4 address, or the first half of an IPv6 one), salted with the date so it can't be linked across days — used only for rate limiting, never shown. Everyday searches are checked against a public list of keyword hashes on your own device and are **not** sent to the server. This device remembers which collections you unlocked (and their keywords) in `localStorage`; "Forget" in the Saved panel removes them. Disable the whole feature with `SPOTS_ENABLED: false` in `config.js`.

## What is stored on your device

- **IndexedDB:** favourites and your saved lists, Home and Work, recent trips, the **trip in progress** (its route and where you are along it, so it can be resumed after a restart), and which offline map areas you downloaded.
- **Cache API:** the app itself (so it works offline), and the offline map tiles you downloaded or browsed.
- **`localStorage`:** your chosen voice, a few feature switches (TomTom, self-hosted Valhalla), the debug-mode flag, and — only if you used secret collections — the keywords you unlocked and a copy of the public keyword-hash list.

## Debug log

The on-screen debug log (see [Troubleshooting](TROUBLESHOOTING.md)) is local and ephemeral — it never transmits anything, and is off by default. While it is off, the app writes only errors to the browser console (on Android, to the device log, which only someone connecting a computer with developer tools can read); with it on, it writes the full log there too, which can include search text and coordinates.
