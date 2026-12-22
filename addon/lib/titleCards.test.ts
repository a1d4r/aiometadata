/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/titleCards.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

function stub(name: string, exports: any) {
  const id = require.resolve(path.join(__dirname, name));
  require.cache[id] = { id, filename: id, loaded: true, exports } as any;
}

// Metas getMeta builds: a film, and a title whose meta fails.
const METAS: Record<string, any> = {
  'tmdb:680': { id: 'tt0110912', type: 'movie', name: 'Криминальное чтиво', runtime: '2h34min', background: 'https://image.tmdb.org/t/p/w1280/pf.jpg', country: 'United States', countries: ['United States'] },
  'tt0388629': { id: 'tt0388629', type: 'series', name: 'Ван-Пис', runtime: '24min', countries: ['Japan'] },
  // TVDB's series meta for a film Simkl calls a series: no backdrop.
  'tmdb:7': { id: 'tt0173675', type: 'series', name: 'Битва за Москву', runtime: '1h30min', background: null },
};
const ANIME = new Set(['tt0388629', 'tt0000001']);
const asked: string[] = [];
stub('getCache', {
  cacheWrapMetaSmart: async (_uuid: string, id: string, build: () => Promise<any>) => build(),
});
stub('getMeta', {
  getMeta: async (_type: string, _language: string, id: string) => {
    asked.push(id);
    if (!METAS[id]) throw new Error('no meta');
    return { meta: METAS[id] };
  },
  resolveArtworkForProfile: async () => ({ poster: 'https://image.tmdb.org/t/p/w500/p.jpg', background: 'https://image.tmdb.org/t/p/w1280/b.jpg', logo: null, landscapePosterUrl: null }),
  fetchTmdbDetails: async () => null,
});
stub('metaArt', { applyMetaArt: () => {} });
// «Уловки разума»: an IMDb id matched to a TMDB series TMDB gives no IMDb id.
stub('imdbMatch', { tmdbIdForMatchedImdb: (type: string, id: string) => (type === 'series' && id === 'tt32644594' ? 'tmdb:252346' : null) });
METAS['tmdb:252346'] = { id: 'tt9999999', imdb_id: 'tt9999999', type: 'series', name: 'Уловки разума', runtime: '50min', background: 'https://image.tmdb.org/t/p/w1280/u.jpg' };
stub(path.join('jellyfin', 'canonicalIds'), {
  isAnimeTitle: (id: string) => ANIME.has(id),
  canonicalIds: async (ids: any) => ({ imdb: ids.imdb, tmdb: ids.tmdb, tvdb: ids.tvdb }),
});
const { titleCards } = require('./titleCards');

const film = { id: 'tmdb:680', type: 'movie', name: 'Pulp Fiction', _tmdbId: '680', _imdbId: 'tt0110912', _artSource: 'tmdb' };
const failing = { id: 'tmdb:9', type: 'movie', name: 'Gone', _tmdbId: '9', _imdbId: 'tt0000009', _artSource: 'tmdb' };
const anime = { id: 'tt0388629', type: 'series', name: 'One Piece', _artSource: 'simkl' };
const deadAnime = { id: 'tt0000001', type: 'series', name: 'Dead', _artSource: 'simkl' };

test('full: every card is the title meta', async () => {
  asked.length = 0;
  const [a, b] = await titleCards({ language: 'ru-RU' }, 'u', [film, anime], true);
  assert.deepEqual(asked, ['tmdb:680', 'tt0388629']);
  assert.equal(a.runtime, '2h34min');
  assert.deepEqual(a.countries, ['United States']);
  assert.equal(b.runtime, '24min');
});

test('full: a film whose meta fails gets the light card, an anime row goes as it came', async () => {
  const [a, b] = await titleCards({ language: 'ru-RU' }, 'u', [failing, deadAnime], true);
  assert.equal(a.id, 'tt0000009');
  assert.equal(a.background, 'https://image.tmdb.org/t/p/w1280/b.jpg');
  assert.equal(a.runtime, undefined);
  assert.equal(b, deadAnime);
});

test('full: a meta without a backdrop takes the light card one', async () => {
  const bare = { id: 'tmdb:7', type: 'series', name: 'Battle of Moscow', _tmdbId: '7', _artSource: 'simkl' };
  const [a] = await titleCards({ language: 'ru-RU' }, 'u', [bare], true);
  assert.equal(a.runtime, '1h30min');
  assert.equal(a.background, 'https://image.tmdb.org/t/p/w1280/b.jpg');
  const [b] = await titleCards({ language: 'ru-RU' }, 'u', [film], true);
  assert.equal(b.background, 'https://image.tmdb.org/t/p/w1280/pf.jpg');
});

test('full: a title with no backdrop anywhere but Simkl goes out with the one of Simkl', async () => {
  const { resolveArtworkForProfile } = require('./getMeta');
  const id = require.resolve(path.join(__dirname, 'getMeta'));
  require.cache[id]!.exports.resolveArtworkForProfile = async () => ({ poster: null, background: null, logo: null, landscapePosterUrl: null });
  try {
    const bg = 'https://simkl.in/fanart/11/11a7359c1d08a1b2c3_medium.jpg';
    const row = { id: 'tmdb:7', type: 'series', name: 'Battle of Moscow', _tmdbId: '7', _artSource: 'simkl', background: bg };
    const [a] = await titleCards({ language: 'ru-RU' }, 'u', [row], true);
    assert.equal(a.background, bg);
  } finally {
    require.cache[id]!.exports.resolveArtworkForProfile = resolveArtworkForProfile;
  }
});

test('a matched IMDb id is built from its TMDB title', async () => {
  asked.length = 0;
  const [a] = await titleCards({ language: 'ru-RU' }, 'u', [{ id: 'tt32644594', type: 'series', name: 'Mind Games', _artSource: 'simkl' }], true);
  assert.deepEqual(asked, ['tmdb:252346']);
  assert.equal(a.runtime, '50min');
  assert.equal(a.id, 'tt32644594');
});

test('without full and an age cap: the light card for a film, the meta for an anime', async () => {
  asked.length = 0;
  const [a, b] = await titleCards({ language: 'ru-RU' }, 'u', [film, anime]);
  assert.deepEqual(asked, ['tt0388629']);
  assert.equal(a.runtime, undefined);
  assert.equal(a.id, 'tt0110912');
  assert.equal(b.runtime, '24min');
});
