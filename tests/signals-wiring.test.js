import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// app.js can't run without a browser and a map, so these guard the seams a typo would silently break: an id that
// app.js looks up but index.html never defines, or a CONFIG key the code reads but config.js never declares. Either
// fails quietly in the browser (a null element, an `undefined` threshold) rather than loudly.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(`${root}${f}`, 'utf8');
const app = read('app.js');
const html = read('index.html');
const config = read('config.js');
const css = read('style.css');

test('every SIGNAL_* config key app.js reads is declared in config.js', () => {
  const used = new Set([...app.matchAll(/CONFIG\.(SIGNAL_[A-Z_]+)/g)].map((m) => m[1]));
  assert.ok(used.size >= 8, 'expected app.js to use the signal thresholds');
  const missing = [...used].filter((key) => !new RegExp(`^\\s*${key}:`, 'm').test(config));
  assert.deepEqual(missing, [], `used but not declared in config.js: ${missing.join(', ')}`);
});

test('the signal element ids app.js looks up exist in index.html', () => {
  for (const id of ['nav-banner-signal', 'nav-banner-signal-text', 'signal-voice-toggle']) {
    assert.ok(app.includes(`getElementById('${id}')`), `app.js should look up #${id}`);
    assert.ok(html.includes(`id="${id}"`), `index.html is missing #${id}`);
  }
});

test('the signal voice toggle is an accessible switch that starts on, matching its on-by-default setting', () => {
  const tag = html.match(/<button id="signal-voice-toggle"[^>]*>/)[0];
  assert.match(tag, /role="switch"/);
  assert.match(tag, /aria-checked="true"/);
  assert.match(tag, /aria-label="[^"]+"/);
  // Off only when explicitly stored as '0', so a first visit (nothing stored) gets spoken alerts.
  assert.match(app, /localStorage\.getItem\(SIGNAL_VOICE_STORAGE_KEY\) !== '0'/);
});

test('the spoken alert is gated on the setting, the on-screen row is not', () => {
  const speakFn = app.match(/function checkSignalAnnouncement\([\s\S]*?\n}\n/)[0];
  assert.match(speakFn, /if \(!signalVoiceAlertsEnabled/);
  const alertsFn = app.match(/function updateSignalAlerts\([\s\S]*?\n}\n/)[0];
  assert.ok(!alertsFn.includes('signalVoiceAlertsEnabled'), 'the visual row must show whatever the voice setting is');
});

test('signal styling hooks used by app.js exist in style.css', () => {
  for (const selector of ['#nav-banner-signal', '.route-option-signals']) {
    assert.ok(css.includes(selector), `style.css is missing ${selector}`);
  }
});

test('route signals are cleared wherever the drive route line is cleared', () => {
  // Every place that blanks the primary route source must also blank the signal markers, or they'd float with no route.
  const clears = [...app.matchAll(/getSource\('route'\)\.setData\(emptyFeatureCollection\(\)\)[^\n]*\n([^\n]*)/g)];
  assert.ok(clears.length >= 2);
  for (const [, nextLine] of clears) assert.match(nextLine, /paintRouteSignals\(null\)/);
});

test('the trace_attributes body app.js sends only uses keys the Worker proxy accepts', () => {
  // The proxy rejects any key it does not whitelist, so a new field here would silently break speed limits AND signals
  // on the self-hosted path (the public server would accept it, which hides the break until you drive in coverage).
  const call = app.match(/fetchValhalla\('trace_attributes', shape, \{([^}]*)\}/)[1];
  const sent = call.split(',').map((part) => part.split(':')[0].trim()).filter(Boolean);
  const proxy = read('lib/valhalla-proxy.js');
  const allowed = proxy.match(/const TRACE_KEYS = new Set\(\[([^\]]*)\]/)[1].match(/'([^']+)'/g).map((k) => k.slice(1, -1));
  assert.deepEqual(sent.filter((k) => !allowed.includes(k)), [], `app.js sends ${sent} but the proxy allows ${allowed}`);
});

test('route cards are re-chipped on every repaint, and the old single-purpose speed-limit entry points are gone', () => {
  const paint = app.match(/function paintRouteOptionCards\([\s\S]*?\n}\n/)[0];
  assert.match(paint, /paintSignalChips\(\)/);
  assert.match(paint, /refreshRouteOptionSignalCounts\(\)/);
  assert.ok(!app.includes('updateSpeedLimitProfileForRoute') && !app.includes('fetchSpeedLimitProfile'), 'renamed to updateRouteAttributesForRoute/fetchTraceAttributes');
});

test('signals are only requested and shown for drive routes', () => {
  assert.match(app.match(/function refreshRouteOptionSignalCounts\([\s\S]*?\n}\n/)[0], /travelMode !== 'drive'/);
  assert.match(app.match(/function paintSignalChips\([\s\S]*?\n}\n/)[0], /travelMode !== 'drive'/);
  assert.match(app.match(/function updateRouteAttributesForRoute\([\s\S]*?\n}\n/)[0], /travelMode !== 'drive'/);
});
