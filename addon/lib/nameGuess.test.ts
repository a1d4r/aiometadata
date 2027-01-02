/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test --test-force-exit addon/lib/nameGuess.test.ts
 *
 * getTmdb.ts does not guess a film's IMDb id by its title and year (nameToImdb) when TMDB has none.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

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

let tmdb: Record<string, any>;
let asked: string[];

stub('name-to-imdb', (query: any, cb: any) => {
  asked.push(`nameToImdb ${query.name}`);
  cb(null, 'tt0848228', { meta: { id: 'tt0848228', name: 'The Avengers', year: 2012 } });
});
stub('./getCache', { cacheWrapGlobal: (_key: string, build: () => Promise<any>) => build(), stableStringify: JSON.stringify });
stub('./imdb', { getMetaFromImdbIo: async () => null, scrapeSingleImdbResultByTitle: async () => null });
stub('./requestTracker', { trackProviderCall: () => {} });
require('undici').fetch = async (url: string) => {
  const path = new URL(url).pathname.replace('/3', '');
  asked.push(path);
  return Response.json(tmdb[path]);
};

const { movieInfo } = require('./getTmdb');
const config: any = { apiKeys: { tmdb: 'k' } };

beforeEach(() => {
  asked = [];
});

test('a film TMDB has no IMDb id for comes without one, and no name is looked up', async () => {
  tmdb = { '/movie/730169': { id: 730169, title: 'The Таймашин', original_title: 'The Таймашин', release_date: '2012-01-01', imdb_id: null, external_ids: { imdb_id: null } } };
  const film = await movieInfo({ id: 730169 }, config);
  assert.equal(film.title, 'The Таймашин');
  assert.equal(film.imdb_id, null);
  assert.equal(film.external_ids.imdb_id, null);
  assert.deepEqual(asked, ['/movie/730169']);
});

test("TMDB's own IMDb id stays", async () => {
  tmdb = { '/movie/24428': { id: 24428, title: 'The Avengers', release_date: '2012-04-25', imdb_id: 'tt0848228' } };
  assert.equal((await movieInfo({ id: 24428 }, config)).imdb_id, 'tt0848228');
  assert.deepEqual(asked, ['/movie/24428']);
});
