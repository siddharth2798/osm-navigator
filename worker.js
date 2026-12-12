// Worker entry point for the Cloudflare Worker + static assets deployment
// (see wrangler.jsonc). Adds a few dynamic API routes; everything else falls
// through to env.ASSETS as a static file.
import { routeApi } from './lib/api-router.js';
import { handleSpotsRequest } from './lib/spots-api.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Proxy routes (method-restricted; see lib/api-router.js). functions/api/* are Pages Functions and never run under
    // this plain-Worker deployment, so these are the routes that are actually live.
    const api = routeApi(request, env, url);
    if (api) return api;
    // Optional secret spot collections (docs/SPOT_COLLECTIONS.md); 501 unless a D1 binding named DB exists.
    if (url.pathname === '/api/spots' || url.pathname.startsWith('/api/spots/')) return handleSpotsRequest(request, env);
    return env.ASSETS.fetch(request);
  },
};
