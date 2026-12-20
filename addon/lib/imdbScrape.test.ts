/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/imdbScrape.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { scrapesImdb } from './imdbScrape';

const on = { tmdb: { scrapeImdb: true } };

test('the config decides while IMDB_SCRAPE is unset or anything but 0', () => {
  assert.equal(scrapesImdb(on, {}), true);
  assert.equal(scrapesImdb(on, { IMDB_SCRAPE: '1' }), true);
  assert.equal(scrapesImdb(on, { IMDB_SCRAPE: '' }), true);
  assert.equal(scrapesImdb({ tmdb: { scrapeImdb: false } }, {}), false);
  assert.equal(scrapesImdb({}, {}), false);
  assert.equal(scrapesImdb(undefined, {}), false);
});

test('IMDB_SCRAPE=0 turns it off whatever the config says', () => {
  assert.equal(scrapesImdb(on, { IMDB_SCRAPE: '0' }), false);
  assert.equal(scrapesImdb(on, { IMDB_SCRAPE: ' 0 ' }), false);
});

test('getTmdb.ts asks it, not the config flag, before scraping', () => {
  const src = readFileSync(path.join(__dirname, 'getTmdb.ts'), 'utf8');
  assert.match(src, /\/\/ Strategy 2: Scraper Fallback\s+if \(!data\.imdb_id && currentTmdbId && type && scrapesImdb\(config\)\)/);
  assert.doesNotMatch(src, /config\?\.tmdb\?\.scrapeImdb/);
});
