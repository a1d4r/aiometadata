/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test --test-force-exit addon/lib/nameGuess.test.ts
 *
 * The IMDb id getTmdb.ts guesses by a film's title and year (nameToImdb) when TMDB has none.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import consola from 'consola';

// getTmdb.ts imports './x.js' as the build emits it; ts-node outside the project finds only './x.ts'.
{
  const Module = require('node:module');
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request: string, ...rest: any[]) {
    try {
      return resolve.call(this, request, ...rest);
    } catch (error) {
      if (request.startsWith('.') && request.endsWith('.js')) return resolve.call(this, request.slice(0, -3), ...rest);
      throw error;
    }
  };
}

function stub(name: string, exports: any) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports } as any;
}

// What nameToImdb answers, and TMDB by path: a body, or a status to refuse with.
let guess: { id: string; name: string; year: number };
let tmdb: Record<string, any>;
let asked: string[];
const warnings: string[] = [];

stub('name-to-imdb', (_query: any, cb: any) => cb(null, guess.id, { meta: guess }));
stub('./getCache', { cacheWrapGlobal: (_key: string, build: () => Promise<any>) => build(), stableStringify: JSON.stringify });
stub('./imdb', { getMetaFromImdbIo: async () => null, scrapeSingleImdbResultByTitle: async () => null });
stub('./requestTracker', { trackProviderCall: () => {} });
require('undici').fetch = async (url: string) => {
  const path = new URL(url).pathname.replace('/3', '');
  asked.push(path);
  const body = tmdb[path];
  return typeof body === 'number' ? Response.json({ status_message: 'refused' }, { status: body }) : Response.json(body);
};
consola.warn = ((message: string) => warnings.push(message)) as any;

const { movieInfo } = require('./getTmdb');
const config: any = { apiKeys: { tmdb: 'k' } };
const AVENGERS = { movie_results: [{ id: 24428 }], tv_results: [] };
const NOBODY = { movie_results: [], tv_results: [] };

beforeEach(() => {
  asked = [];
  warnings.length = 0;
  guess = { id: 'tt0848228', name: 'The Avengers', year: 2012 };
  tmdb = { '/movie/730169': { id: 730169, title: 'The Таймашин', original_title: 'The Таймашин', release_date: '2012-01-01', imdb_id: null, external_ids: { imdb_id: null } } };
});

test('a guess TMDB links to another film is not taken', async () => {
  tmdb['/find/tt0848228'] = AVENGERS;
  const film = await movieInfo({ id: 730169 }, config);
  assert.equal(film.imdb_id, null);
  assert.equal(film.external_ids.imdb_id, null);
  assert.deepEqual(asked, ['/movie/730169', '/find/tt0848228']);
  assert.deepEqual(warnings, ['[TMDB] Rejected nameToImdb match for movie 730169: TMDB links tt0848228 to another title']);
});

test('a guess TMDB links to nothing, or to this very film, is taken', async () => {
  for (const found of [NOBODY, { movie_results: [{ id: 730169 }], tv_results: [] }]) {
    tmdb['/find/tt0848228'] = found;
    const film = await movieInfo({ id: 730169 }, config);
    assert.equal(film.imdb_id, 'tt0848228');
    assert.equal(film.external_ids.imdb_id, 'tt0848228');
  }
  assert.deepEqual(warnings, []);
});

test('TMDB refusing to say whose the guess is: the film comes without an id, asked once', async () => {
  tmdb['/find/tt0848228'] = 500;
  const film = await movieInfo({ id: 730169 }, config);
  assert.equal(film.title, 'The Таймашин');
  assert.equal(film.imdb_id, null);
  assert.deepEqual(asked, ['/movie/730169', '/find/tt0848228']);
  assert.match(warnings.join(), /could not ask TMDB whose it is \(refused\)/);
});

test('TMDB is not asked about a guess the title check turns down, nor about a film with its own id', async () => {
  guess = { id: 'tt1375666', name: 'Inception', year: 2010 };
  assert.equal((await movieInfo({ id: 730169 }, config)).imdb_id, null);
  assert.match(warnings.join(), /failed title verification/);
  tmdb['/movie/24428'] = { id: 24428, title: 'The Avengers', release_date: '2012-04-25', imdb_id: 'tt0848228' };
  assert.equal((await movieInfo({ id: 24428 }, config)).imdb_id, 'tt0848228');
  assert.deepEqual(asked, ['/movie/730169', '/movie/24428']);
});
