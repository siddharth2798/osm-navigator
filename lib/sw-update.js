// What to do when a new service worker takes over a page that is already open (pure, so it can be unit-tested).
//
// The service worker serves the app shell cache-first, so on the first visit after a deploy the page you are looking at
// was built from the OLD files even though the new ones are already installed. Reloading fixes that, but a reload at the
// wrong moment loses work — a half-typed search, an open form, or (worst) a trip in progress — so this only reloads
// when the page has only just opened and nothing has been touched yet.

export const AUTO_RELOAD_WINDOW_MS = 20000;

/**
 * @param {object} s
 * @param {boolean} s.hadController   the page was already controlled by a service worker when it loaded
 * @param {boolean} s.navigating      turn-by-turn navigation or transit tracking is active
 * @param {boolean} s.layerOpen       a panel, sheet, prompt or the add-spot flow is open
 * @param {boolean} s.hasSearchText   something is typed in the search box
 * @param {number}  s.msSinceLoad     how long this page has been open
 * @returns {'ignore' | 'reload' | 'prompt' | 'wait'}
 *   ignore — first-ever install: the page already runs the newest code
 *   reload — safe to reload right now
 *   prompt — offer a "Reload now" button instead
 *   wait   — a trip is in progress: do nothing now (the next launch will be current)
 */
export function updateAction({ hadController, navigating, layerOpen, hasSearchText, msSinceLoad }) {
  if (!hadController) return 'ignore';
  if (navigating) return 'wait';
  if (msSinceLoad < AUTO_RELOAD_WINDOW_MS && !layerOpen && !hasSearchText) return 'reload';
  return 'prompt';
}
