/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/animeFranchise.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { byReleased, collectionsOf, familyOf, gate, GateBusy, lookUpAnimeFranchise, missingParts, pickSuggestion, searchCacheClassifier, type Entry, type Maps } from './animeFranchise';

// Entries as id-mapper holds them (Fribb with animeApi; imdb_ids keeps every part), 17.12.2026.
const KAGUYA_TV = 354198;
const entries: Entry[] = [
  // Kaguya-sama: three seasons, the OVA and "Stairway to Adulthood" in the show's season 0, the film.
  { anilist_id: 101921, mal_id: 37999, kitsu_id: 41373, tvdb_id: KAGUYA_TV, themoviedb_id: 83121, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 1 }, imdb_ids: ['tt9522300'] },
  { anilist_id: 112641, mal_id: 40591, kitsu_id: 42632, tvdb_id: KAGUYA_TV, themoviedb_id: 83121, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 2 }, imdb_ids: ['tt9522300'] },
  { anilist_id: 125368, mal_id: 43609, kitsu_id: 43731, tvdb_id: KAGUYA_TV, themoviedb_id: 83121, themoviedb_type: 'tv', type: 'OVA', season: { tvdb: 0 }, imdb_ids: ['tt9522300'] },
  { anilist_id: 194884, mal_id: 61903, kitsu_id: 49998, tvdb_id: KAGUYA_TV, themoviedb_id: 83121, themoviedb_type: 'tv', type: 'SPECIAL', season: { tvdb: 0 }, imdb_ids: ['tt9522300'] },
  { anilist_id: 151384, mal_id: 52198, kitsu_id: 46206, tvdb_id: KAGUYA_TV, themoviedb_id: 997317, themoviedb_type: 'movie', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt23770418'] },
  // A trailer with no ids to search by: no title in animeApi.
  { anilist_id: 165557, mal_id: 50325, kitsu_id: 45542, type: 'SPECIAL' },
  // Demon Slayer: the show, two films, two recap films with neither an AniList nor a MAL id.
  { anilist_id: 101922, mal_id: 38000, tvdb_id: 348545, themoviedb_id: 85937, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 1 }, imdb_ids: ['tt9335498'] },
  { anilist_id: 112151, mal_id: 40456, tvdb_id: 348545, themoviedb_id: 635302, themoviedb_type: 'movie', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt11032374'] },
  { anilist_id: 178788, mal_id: 59192, tvdb_id: 348545, themoviedb_id: 1311031, themoviedb_type: 'movie', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt32820897'] },
  { anilist_id: null, mal_id: null, tvdb_id: 348545, themoviedb_id: 811948, themoviedb_type: 'movie', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt31497548'] },
  { anilist_id: null, mal_id: null, tvdb_id: 348545, themoviedb_id: 85937, themoviedb_type: 'tv', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt9335498'] },
  // Bleach: Fribb files Thousand-Year Blood War as the show's season 17; kitsu-imdb gives it its own id.
  { anilist_id: 269, mal_id: 269, kitsu_id: 244, tvdb_id: 74796, themoviedb_id: 30984, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 1 }, imdb_ids: ['tt0434665'] },
  { anilist_id: 116674, mal_id: 41467, kitsu_id: 43078, tvdb_id: 74796, themoviedb_id: 30984, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 17 }, imdb_ids: ['tt0434665'] },
  { anilist_id: 1686, mal_id: 1686, tvdb_id: 74796, themoviedb_id: 15815, themoviedb_type: 'movie', type: 'MOVIE', season: { tvdb: 0 }, imdb_ids: ['tt1105263'] },
  // A show the maps know alone.
  { anilist_id: 1, mal_id: 1, kitsu_id: 1, tvdb_id: 76885, themoviedb_id: 30991, themoviedb_type: 'tv', type: 'TV', season: { tvdb: 1 }, imdb_ids: ['tt0213338'] },
];
const kitsuImdb: Record<number, string> = { 41373: 'tt9522300', 42632: 'tt9522300', 43731: 'tt9522300', 49998: 'tt9522300', 45542: 'tt9522300', 46206: 'tt23770418', 244: 'tt0434665', 43078: 'tt14986406', 1: 'tt0213338' };
const titles: Record<number, string> = {
  125368: 'Kaguya-sama wa Kokurasetai? Tensai-tachi no Renai Zunousen OVA',
  194884: 'Kaguya-sama wa Kokurasetai: Otona e no Kaidan',
};
// Wikidata's tables: the Bleach films are films; the rest is not there.
const kinds: Record<string, 'movie' | 'series'> = { tt1105263: 'movie', tt0434665: 'series' };

const maps: Maps = {
  byImdb: (id) => entries.filter((entry) => entry.imdb_ids?.includes(id)),
  byKitsu: (id) => entries.find((entry) => entry.kitsu_id === id) || null,
  byTvdb: (id) => entries.filter((entry) => entry.tvdb_id === id),
  byTmdbTv: (id) => entries.filter((entry) => entry.themoviedb_type === 'tv' && entry.themoviedb_id === id),
  kitsuImdb: (id) => kitsuImdb[id] || null,
  kitsuIdsOfImdb: (id) => Object.entries(kitsuImdb).filter(([, imdb]) => imdb === id).map(([kitsu]) => Number(kitsu)),
  titleOf: (entry) => (entry.anilist_id && titles[entry.anilist_id]) || null,
  kindOf: (id) => kinds[id] || null,
};

test('Kaguya-sama: the film by the maps, the specials of season 0 to search for', () => {
  const family = familyOf('tt9522300', maps)!;
  assert.deepEqual(family.members, [{ id: 'tt9522300', type: 'series' }, { id: 'tt23770418', type: 'movie' }]);
  assert.deepEqual(family.searches.map((search) => search.key), ['al:194884', 'al:125368']);
  assert.equal(family.root, 'tt9522300');
});

test('the same family from the film, with the show as its root', () => {
  const family = familyOf('tt23770418', maps)!;
  assert.deepEqual(new Set(family.members.map((member) => member.id)), new Set(['tt9522300', 'tt23770418']));
  assert.equal(family.root, 'tt9522300');
});

test('Demon Slayer: the films, not the recap films without an AniList or MAL id', () => {
  const family = familyOf('tt9335498', maps)!;
  assert.deepEqual(family.members.map((member) => member.id), ['tt9335498', 'tt11032374', 'tt32820897']);
  assert.deepEqual(family.searches, []);
});

test('Bleach: Thousand-Year Blood War by kitsu-imdb, both ways', () => {
  const fromShow = familyOf('tt0434665', maps)!;
  assert.deepEqual(fromShow.members, [
    { id: 'tt0434665', type: 'series' },
    { id: 'tt14986406', type: 'series' },
    { id: 'tt1105263', type: 'movie' },
  ]);
  const fromSequel = familyOf('tt14986406', maps)!;
  assert.deepEqual(new Set(fromSequel.members.map((member) => member.id)), new Set(['tt0434665', 'tt14986406', 'tt1105263']));
  assert.equal(fromSequel.root, 'tt0434665');
});

test('Wikidata decides the kind before the maps', () => {
  const special = { ...entries[0], anilist_id: 5, imdb_ids: ['tt0079833'], type: 'SPECIAL', themoviedb_type: null, season: { tvdb: 0 } };
  const lupin: Maps = { ...maps, byTvdb: (id) => [...maps.byTvdb(id), ...(id === KAGUYA_TV ? [special] : [])], kindOf: (id) => (id === 'tt0079833' ? 'movie' : null) };
  assert.deepEqual(familyOf('tt9522300', lupin)!.members.find((member) => member.id === 'tt0079833'), { id: 'tt0079833', type: 'movie' });
});

test('a title alone in the maps has no family besides itself; one not in the maps has none', () => {
  assert.deepEqual(familyOf('tt0213338', maps)!.members, [{ id: 'tt0213338', type: 'series' }]);
  assert.equal(familyOf('tt0111161', maps), null);
});

const known = (id: string) => maps.byImdb(id).length > 0 || maps.kitsuIdsOfImdb(id).length > 0;

test("IMDb's first suggestion, found by the romaji title", () => {
  const stairway = [{ id: 'tt39287518', qid: 'tvSeries', title: 'Kaguya-sama: Love Is War - Stairway to Adulthood' }];
  assert.deepEqual(pickSuggestion(stairway, titles[194884], known), { id: 'tt39287518', type: 'series' });
  const sealedSword = [{ id: 'tt8421292', qid: 'tvMovie', title: 'Bleach: The Sealed Sword Frenzy' }];
  assert.deepEqual(pickSuggestion(sealedSword, 'Bleach: The Sealed Sword Frenzy', known), { id: 'tt8421292', type: 'movie' });
});

test('only the first suggestion: past a video comes the live-action film of the same name', () => {
  const ova = [
    { id: 'tt21599874', qid: 'video', title: 'Kaguya-sama wa Kokurasetai: Tensai-tachi no Renai Zunousen OVA' },
    { id: 'tt9816396', qid: 'movie', title: 'Kaguya-sama: Love Is War' },
  ];
  assert.equal(pickSuggestion(ova, titles[125368], known), null);
});

test('no title the maps know, none with one word in common, none of a kind not wanted', () => {
  assert.equal(pickSuggestion([{ id: 'tt9522300', qid: 'tvSeries', title: 'Kaguya-sama: Love Is War' }], titles[194884], known), null);
  assert.equal(pickSuggestion([{ id: 'tt0003639', qid: 'movie', title: 'Naruto Rises' }], 'Naruto: The Cross Roads', known), null);
  assert.equal(pickSuggestion([{ id: 'tt1', qid: 'tvEpisode', title: 'Kaguya-sama Stairway' }], titles[194884], known), null);
  assert.equal(pickSuggestion([], titles[194884], known), null);
});

test('by release date, the undated last', () => {
  const rows = byReleased([{ id: 'c' }, { id: 'b', released: '2025-12-31T11:00:00.000Z' }, { id: 'a', released: '2019-01-12T00:00:00.000Z' }]);
  assert.deepEqual(rows.map((row) => row.id), ['a', 'b', 'c']);
});

test('collections come with the films the maps found, not with the rest', () => {
  const members = [{ id: 'tt12343534', type: 'series' as const }, { id: 'tt14331144', type: 'movie' as const }];
  const metas = [
    { id: 'tt12343534', type: 'series', imdb_id: 'tt12343534' },
    { id: 'tt14331144', type: 'movie', imdb_id: 'tt14331144', _tmdbId: '810693', belongsToCollection: { id: 'tmdb.collection.1529614' } },
    // A recap film the search or a collection brought: its own collection stays out.
    { id: 'tt31497548', type: 'movie', imdb_id: 'tt31497548', _tmdbId: '811948', belongsToCollection: { id: 'tmdb.collection.1565118' } },
    null,
  ];
  assert.deepEqual(collectionsOf(metas, members), ['tmdb.collection.1529614']);
  assert.deepEqual(missingParts(metas, ['810693', '1374534', '1374534', '1503562']), ['1374534', '1503562']);
});

test('a recap film is not in its own row, so it has no franchise', () => {
  assert.equal(familyOf('tt31497548', maps), null);
});

test('a found id and a miss are cached for the full time, errors never', () => {
  assert.deepEqual(searchCacheClassifier({ found: { id: 'tt39287518', type: 'series' } }), { type: 'SUCCESS', ttl: null });
  assert.deepEqual(searchCacheClassifier({ found: null }), { type: 'SUCCESS', ttl: null });
  assert.equal(searchCacheClassifier(null, new Error('x')).type, 'SKIP_CACHE');
});

test('the gate lets two run at once and hands a freed place to the next in line', async () => {
  const two = gate(2);
  let running = 0;
  let most = 0;
  const job = () => two(async () => {
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
  });
  await Promise.all([job(), job(), job(), job(), job()]);
  assert.equal(most, 2);
  assert.equal(running, 0);
});

test('the gate refuses past its line and a turn that came too late', async () => {
  const one = gate(1, 1, 20);
  const slow = (ms: number) => one(() => new Promise((resolve) => setTimeout(resolve, ms)));
  const first = slow(50);
  const second = slow(1); // waits 50 ms > 20: refused when its turn comes
  await assert.rejects(slow(1), GateBusy); // the line holds one
  await first;
  await assert.rejects(second, GateBusy);
  await one(async () => undefined); // the place came back
});

// The live wiring, with the maps and the cards stubbed: id-mapper as the fixtures above.
function stub(name: string, exports: any) {
  const id = require.resolve(path.join(__dirname, name));
  require.cache[id] = { id, filename: id, loaded: true, exports } as any;
}
stub('id-mapper', {
  getSiblingsByImdbId: maps.byImdb,
  getMappingByKitsuId: maps.byKitsu,
  getSiblingsByTvdbId: maps.byTvdb,
  getSeriesMappingsByTmdbId: maps.byTmdbTv,
  getKitsuToImdbMapping: (id: number) => (kitsuImdb[id] ? { imdb_id: kitsuImdb[id] } : null),
  getKitsuToImdbMappingsByImdbId: (id: string) => maps.kitsuIdsOfImdb(id).map((kitsu_id) => ({ kitsu_id })),
  getAnimeApiTitle: () => null, // no searches: the row is the maps' own
});
stub('id-mappings', { getMovieByImdb: () => undefined, getSeriesByImdb: () => undefined });
stub('titleCards', { previewMeta: async (_config: any, _uuid: string, _type: string, id: string) => (id === 'tt9522300' ? { id, name: 'Kaguya-sama' } : null) });

test('the meta gets animeFranchise even when another hook copied it first', async () => {
  const show = { id: 'tt9522300', imdb_id: 'tt9522300', type: 'series', name: 'Kaguya-sama' };
  const add = await lookUpAnimeFranchise([show], {}, 'u');
  const [copied] = add([{ ...show, kpId: 1 }]);
  assert.deepEqual(copied.animeFranchise, { id: 'tt9522300', name: 'Kaguya-sama' });
  assert.equal(copied.kpId, 1);
});

test("a film's franchise is named after its show", async () => {
  const film = { id: 'tt23770418', imdb_id: 'tt23770418', type: 'movie', name: 'The First Kiss' };
  const [meta] = (await lookUpAnimeFranchise([film], {}, 'u'))([film]);
  assert.deepEqual(meta.animeFranchise, { id: 'tt23770418', name: 'Kaguya-sama' });
});

test('no field for a title alone in the maps, for one not in them, for a recap film', async () => {
  for (const meta of [
    { id: 'tt0213338', type: 'series', name: 'Cowboy Bebop' },
    { id: 'tt0137523', type: 'movie', name: 'Fight Club' },
    { id: 'tt31497548', type: 'movie', name: 'To the Hashira Training' },
  ]) {
    const [out] = (await lookUpAnimeFranchise([meta], {}, 'u'))([meta]);
    assert.equal(out.animeFranchise, undefined, meta.id);
  }
});
