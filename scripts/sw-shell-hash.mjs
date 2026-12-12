// Keeps sw.js's cache name tied to the content of the files it precaches.
//
// sw.js serves the app shell cache-first, and a browser only installs a new service worker when sw.js itself changes
// byte-for-byte. So a deploy that changes app.js but forgets to bump the cache version leaves every returning visitor on
// the old code. Instead, SHELL_BUILD in sw.js is a hash of the precached files and the cache is named after it:
// change any shell file and the hash — hence sw.js, hence the cache — must change too. tests/sw-shell.test.js fails when
// it is stale, and `npm run sw:hash` fixes it.
//
//   node scripts/sw-shell-hash.mjs          rewrite SHELL_BUILD in sw.js
//   node scripts/sw-shell-hash.mjs --check  exit 1 if it is out of date (what the test does)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SW_PATH = `${ROOT}sw.js`;

/** The paths listed in SHELL_FILES, in order, read straight from sw.js's source. */
export function shellFilesFrom(swSource) {
  const block = swSource.match(/const SHELL_FILES = \[([\s\S]*?)\];/);
  if (!block) throw new Error('Could not find SHELL_FILES in sw.js');
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** A short hash over every precached file's path and bytes. './' is the page itself, i.e. index.html. */
export function computeShellHash(files, root = ROOT) {
  const hash = createHash('sha256');
  for (const file of files) {
    const path = file === './' ? 'index.html' : file.replace(/^\.\//, '');
    hash.update(`${file}\0`);
    hash.update(readFileSync(`${root}${path}`));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

export function declaredShellBuild(swSource) {
  const match = swSource.match(/const SHELL_BUILD = '([^']*)';/);
  if (!match) throw new Error('Could not find SHELL_BUILD in sw.js');
  return match[1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = readFileSync(SW_PATH, 'utf8');
  const actual = computeShellHash(shellFilesFrom(source));
  const declared = declaredShellBuild(source);
  if (process.argv.includes('--check')) {
    if (actual !== declared) { console.error(`sw.js SHELL_BUILD is ${declared} but the shell files hash to ${actual}. Run: npm run sw:hash`); process.exit(1); }
    console.log(`sw.js SHELL_BUILD is up to date (${actual})`);
  } else if (actual === declared) {
    console.log(`sw.js SHELL_BUILD already ${actual}`);
  } else {
    writeFileSync(SW_PATH, source.replace(/const SHELL_BUILD = '[^']*';/, `const SHELL_BUILD = '${actual}';`));
    console.log(`sw.js SHELL_BUILD: ${declared} -> ${actual}`);
  }
}
