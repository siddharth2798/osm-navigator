import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// wrangler uploads everything under the asset directory (the repo root) except what .assetsignore lists, so a missing
// line here silently publishes the file. This once exposed the owner's private place lists at /places.json.
const lines = readFileSync(new URL('../.assetsignore', import.meta.url), 'utf8')
  .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

const MUST_BE_EXCLUDED = [
  // private data
  'places.json', 'places.csv', 'link.txt', 'seeds/', '.dev.vars', '.env', '.env.*',
  // server-side source and deploy inputs
  'worker.js', 'wrangler.jsonc', 'functions/', 'migrations/', 'package.json', 'package-lock.json',
  // never part of the site
  '.idea/', '.DS_Store', '.git/', '.github/', 'tests/', 'scripts/', 'node_modules/', 'android/', 'www/', '.wrangler/',
];

for (const entry of MUST_BE_EXCLUDED) {
  test(`.assetsignore excludes ${entry}`, () => {
    assert.ok(lines.includes(entry), `add "${entry}" to .assetsignore — otherwise a deploy publishes it`);
  });
}

test('.assetsignore does not exclude files the app loads at runtime', () => {
  for (const needed of ['lib/', 'vendor/', 'icons/', 'index.html', 'app.js', 'spots.js', 'style.css', 'sw.js', 'manifest.json']) {
    assert.ok(!lines.includes(needed), `${needed} must stay published — the app imports or serves it`);
  }
});
