import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { ROOT, shellFilesFrom, computeShellHash, declaredShellBuild } from '../scripts/sw-shell-hash.mjs';
import { updateAction, AUTO_RELOAD_WINDOW_MS } from '../lib/sw-update.js';

const swSource = readFileSync(`${ROOT}sw.js`, 'utf8');
const files = shellFilesFrom(swSource);

test('SHELL_BUILD in sw.js matches the files it precaches — if this fails, run `npm run sw:hash`', () => {
  // A browser only installs a new service worker when sw.js itself changes. This keeps that true whenever any precached
  // file changes, so a forgotten version bump can never leave returning visitors running stale code.
  assert.equal(declaredShellBuild(swSource), computeShellHash(files),
    'a precached file changed without refreshing SHELL_BUILD — run `npm run sw:hash` and commit sw.js');
});

test('the shell cache name is derived from SHELL_BUILD, so a content change always gets a new cache', () => {
  assert.match(swSource, /const SHELL_CACHE_NAME = `navigator-shell-\$\{SHELL_BUILD\}`;/);
  assert.match(declaredShellBuild(swSource), /^[0-9a-f]{12}$/);
});

test('every file the service worker precaches exists (a missing one would make the whole install fail)', () => {
  for (const f of files) {
    const path = f === './' ? 'index.html' : f.replace(/^\.\//, '');
    assert.ok(existsSync(`${ROOT}${path}`), `${f} is listed in SHELL_FILES but does not exist`);
  }
});

test('every local module that app.js and spots.js import is precached, so an offline cold start can load them', () => {
  const imports = new Set();
  for (const src of ['app.js', 'spots.js']) {
    for (const m of readFileSync(`${ROOT}${src}`, 'utf8').matchAll(/from '(\.\/[^']+\.js)'/g)) imports.add(m[1]);
  }
  // native-*.js shims for the Android shell are listed too, except the Android Auto bridge which only exists on that branch.
  const missing = [...imports].filter((i) => !files.includes(i) && !i.includes('native-car'));
  assert.deepEqual(missing, [], `imported but not precached: ${missing.join(', ')}`);
});

test('data files the app fetches at runtime are precached', () => {
  const app = readFileSync(`${ROOT}app.js`, 'utf8');
  for (const m of app.matchAll(/vendor\/(kochi-[a-z-]+\.json)/g)) {
    assert.ok(files.includes(`./vendor/${m[1]}`), `vendor/${m[1]} is fetched by app.js but not precached`);
  }
});

test('the hash really depends on file contents (changing a byte changes it)', () => {
  const a = computeShellHash(['./style.css']);
  const b = computeShellHash(['./style.css', './manifest.json']);
  assert.notEqual(a, b);
  assert.equal(a, computeShellHash(['./style.css']), 'and it is stable');
});

// ---------------------------------------------------------------- update decision (lib/sw-update.js)

const idle = { hadController: true, navigating: false, layerOpen: false, hasSearchText: false, msSinceLoad: 3000 };

test('a brand-new install never reloads (the page already runs the newest code)', () => {
  assert.equal(updateAction({ ...idle, hadController: false }), 'ignore');
});

test('an update right after opening, with nothing touched, reloads silently', () => {
  assert.equal(updateAction(idle), 'reload');
  assert.equal(updateAction({ ...idle, msSinceLoad: AUTO_RELOAD_WINDOW_MS - 1 }), 'reload');
});

test('an update never reloads a trip in progress, however recently the page opened', () => {
  assert.equal(updateAction({ ...idle, navigating: true }), 'wait');
  assert.equal(updateAction({ ...idle, navigating: true, msSinceLoad: 100000, layerOpen: true }), 'wait');
});

test('typed text, an open panel or a long-running page get a prompt instead of a surprise reload', () => {
  assert.equal(updateAction({ ...idle, hasSearchText: true }), 'prompt');
  assert.equal(updateAction({ ...idle, layerOpen: true }), 'prompt');
  assert.equal(updateAction({ ...idle, msSinceLoad: AUTO_RELOAD_WINDOW_MS }), 'prompt');
});
