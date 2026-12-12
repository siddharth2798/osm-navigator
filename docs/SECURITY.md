# Security notes for whoever deploys this

The app has no accounts and holds almost nothing server-side, so most of the risk is in **what the deployment publishes**
and **who can spend your API keys**. This is the checklist. (For what personal data the app touches, see
[PRIVACY.md](PRIVACY.md).)

## 1. Know what gets published

`wrangler.jsonc` serves the whole repository folder as static files (`"directory": "./"`), minus whatever `.assetsignore`
lists. It is a deny-list, so **a new private file in the project root is public on the next deploy until it is listed**.

- Private working files — `places.json`, `places.csv`, `link.txt`, `seeds/*.local.sql`, `.dev.vars`, `.idea/` — are all listed.
  `tests/assetsignore.test.js` fails if any of those lines is removed.
- After every deploy that changes `.assetsignore`, check from outside:
  `curl -s -o /dev/null -w '%{http_code}\n' https://<your-host>/places.json` must print `404`.
- Safer still: deploy from CI or a clean checkout rather than a folder full of local working files.
- If a private file was ever published, deleting it does not recall copies. A secret-map keyword is **not** stored in any
  file (it is a Cloudflare secret), but the *places* in a leaked list are exposed.

## 2. Protect your API keys

These routes are public by design (the app calls them from the browser) and each call can spend a paid or rate-limited
upstream quota: `/api/traffic`, `/api/places` (TomTom), `/api/opencharge-poi` (Open Charge Map), `/api/flights`,
`/api/valhalla-*` (your own server's CPU), `/api/resolve-maps-url`.

The code limits what a call can do — coordinates are validated and rounded, answers are cached for 30–60 seconds, request
sizes are capped, methods are enforced — but **only a rate limit stops someone calling in a loop**. In the Cloudflare
dashboard (Security → WAF → Rate limiting rules), add, per IP address:

| Path | Suggested limit |
|---|---|
| `/api/traffic`, `/api/places`, `/api/opencharge-poi`, `/api/flights`, `/api/resolve-maps-url` | 30 requests / minute |
| `/api/valhalla-route`, `/api/valhalla-height`, `/api/valhalla-trace_attributes` | 20 requests / minute |
| `/api/spots*` (include 401 responses — this also slows guessing a secret-map keyword) | 10 requests / minute |

Also: set a **spend cap and usage alerts** on your TomTom and Open Charge Map accounts, rotate those keys if they were ever
in a place they should not have been, and restrict inbound access to your Valhalla server (Cloudflare Tunnel, or Access with
a service token) so only the Worker can reach it.

## 3. Secret maps (collections)

See [SPOT_COLLECTIONS.md](SPOT_COLLECTIONS.md) for how they work. The security-relevant settings:

- **Keyword strength.** The app publishes a hash of each keyword so it can be recognised on the device without a server
  call. Anyone can try guesses against that hash offline, so a short or dictionary keyword will fall. Use a phrase of
  20+ characters, and set the variable `SPOT_MIN_KEYWORD_LENGTH` (e.g. `20`) so the Worker refuses anything shorter.
  Treat the keyword as a shared password for friends, not as protection for anything confidential.
- **Salts.** Set the secrets `IP_SALT` and `SPOT_SALT` to random strings. Without `IP_SALT` the abuse-limiting hash uses a
  default that is public in this repository.
- **`ADMIN_TOKEN`** (moderation and bulk import): at least 32 random characters, e.g. `openssl rand -hex 32`. It cannot be
  read back from Cloudflare, so keep a copy. Consider putting Cloudflare Access in front of `/api/spots/import` and the
  `PATCH` / `DELETE` routes.
- **Collection ids** are letters and digits only (`food`, `views2`), so two ids can never share one keyword secret.
- **Limits** (see `SPOT_API_LIMITS` in `lib/spots-api.js`): 20 additions per network per day, 5 reports per hour, 30
  reports per map per day, 5,000 spots per map. Rate limits identify an IPv6 visitor by their /64 network, not their
  single address.
- Spot text is stored as plain data and always rendered as text, never as HTML. Invisible and right-to-left-override
  characters are stripped from names and notes.

## 4. The Android app

- Android's cloud backup is **off** (`allowBackup="false"`): saved places, the trip in progress and unlocked secret-map
  keywords are not copied to Google Drive or to a new phone.
- The background-location foreground service is **not exported**, so no other app can start or bind to it.
- Dependencies are patched (`npm audit` should report no critical or high findings). Run `npm audit` before a release; the
  APK embeds whatever `package-lock.json` pins, because CI installs with `npm ci`.
- The release workflows only build after the unit tests pass.

## 5. Content Security Policy

`_headers` sets a strict policy. Two allowances are worth knowing: `script-src` includes `'unsafe-eval'` because Turf.js
6's bundle needs it (a newer Turf may remove the need), and `connect-src` / `img-src` allow any `https:` origin because the
geocoder, router and tile hosts are configurable. If you deploy with fixed hosts, tighten both to a list.

## Reporting a problem

Open an issue, or for something sensitive contact the maintainer directly rather than posting details publicly.
