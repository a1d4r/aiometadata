/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/cinemetaPairs.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cinemetaPairs, pairVideos, lookUpCinemetaPairs, manyHoles, preferLive, HOLES_SHARE, type TitlesOf } from './cinemetaPairs';

const day = (n: number) => new Date(Date.UTC(2020, 0, 1) + n * 86400000).toISOString();
const tmdb = (season: number, episode: number, d: number | null, id = `tt1:${season}:${episode}`) =>
  ({ id, title: `T${season}x${episode}`, season, episode, released: d === null ? null : day(d) });
const cin = (season: number, episode: number, d: number | null) =>
  ({ id: `tt1:${season}:${episode}`, season, episode, released: d === null ? undefined : day(d) });
const pairsOf = (videos: any[], cinemeta: any[]) => Object.fromEntries(cinemetaPairs(videos, cinemeta));
// One fetch for both hosts, `isLive` telling them apart, as most tests here script the answers.
const lookUp = (metas: any[], fetch: (imdbId: string, isLive?: boolean) => Promise<any>, waitMs?: number, titlesOf?: TitlesOf) =>
  lookUpCinemetaPairs(metas, { v3: (id) => fetch(id), live: (id) => fetch(id, true), titlesOf }, waitMs);

test('the same numbering on both sides pairs every episode with itself', () => {
  const videos = [tmdb(1, 1, 0), tmdb(1, 2, 7), tmdb(2, 1, 100), tmdb(2, 2, 107)];
  const out = pairVideos(videos, [cin(1, 1, 0), cin(1, 2, 7), cin(2, 1, 100), cin(2, 2, 107)], 'tt1', '99');
  assert.deepEqual(out.map((v) => [v.id, v.imdbSeason, v.imdbEpisode, v.absoluteEpisode]),
    [['tt1:1:1', 1, 1, 1], ['tt1:1:2', 1, 2, 2], ['tt1:2:1', 2, 1, 3], ['tt1:2:2', 2, 2, 4]]);
  assert.equal(out[0].title, 'T1x1');
});

test('TMDB numbering across seasons maps onto Cinemeta seasons by air date', () => {
  // TMDB: one season E1..E5; Cinemeta: S1 = 2 episodes, S2 = 3 (One Piece in small).
  const videos = [1, 2, 3, 4, 5].map((e) => tmdb(1, e, e * 7, `tt1:1:${e}`));
  const out = pairVideos(videos, [cin(1, 1, 7), cin(1, 2, 14), cin(2, 1, 21), cin(2, 2, 28), cin(2, 3, 35)], 'tt1', '99');
  assert.deepEqual(out.map((v) => v.id), ['tt1:1:1', 'tt1:1:2', 'tt1:2:1', 'tt1:2:2', 'tt1:2:3']);
  assert.deepEqual(out.map((v) => [v.season, v.episode, v.absoluteEpisode]), [[1, 1, 1], [1, 2, 2], [1, 3, 3], [1, 4, 4], [1, 5, 5]]);
});

test('an episode Cinemeta lacks stays unpaired and keeps its id; its neighbours still pair', () => {
  // TMDB E3 is a crossover Cinemeta keeps in season 0 on another day.
  const videos = [1, 2, 3, 4].map((e) => tmdb(1, e, e * 7));
  const pairs = pairsOf(videos, [cin(1, 1, 7), cin(1, 2, 14), cin(2, 1, 28), cin(0, 9, 200)]);
  assert.deepEqual(pairs, { '1:1': [1, 1], '1:2': [1, 2], '1:4': [2, 1] });
  const out = pairVideos(videos, [cin(1, 1, 7), cin(1, 2, 14), cin(2, 1, 28)], 'tt1', '99');
  assert.equal(out[2].id, 'tt1:1:3');
  assert.equal(out[2].imdbSeason, undefined);
  assert.equal(out[2].absoluteEpisode, 3);
});

test('a wrong date between matches is paired by position when both gaps are the same size', () => {
  const videos = [1, 2, 3, 4].map((e) => tmdb(1, e, e * 7));
  // Cinemeta has E3 a month late.
  assert.deepEqual(pairsOf(videos, [cin(1, 1, 7), cin(1, 2, 14), cin(1, 3, 50), cin(1, 4, 28)])['1:3'], [1, 3]);
});

test('a wrong date that matches the neighbour aired the same day is undone', () => {
  // Cinemeta puts E2 and E3 on day 14; TMDB has E3 on day 21. The date match may take E2 <-> C3.
  const videos = [1, 2, 3, 4].map((e) => tmdb(1, e, e * 7));
  const pairs = pairsOf(videos, [cin(1, 1, 7), cin(1, 2, 14), cin(1, 3, 14), cin(1, 4, 28)]);
  assert.deepEqual(pairs, { '1:1': [1, 1], '1:2': [1, 2], '1:3': [1, 3], '1:4': [1, 4] });
});

test('upcoming episodes without a date pair by position only when both tails are as long', () => {
  const videos = [tmdb(1, 1, 7), tmdb(1, 2, 14), tmdb(1, 3, 21)];
  assert.deepEqual(pairsOf(videos, [cin(1, 1, 7), cin(1, 2, null), cin(1, 3, null)]),
    { '1:1': [1, 1], '1:2': [1, 2], '1:3': [1, 3] });
  assert.deepEqual(pairsOf(videos, [cin(1, 1, 7), cin(1, 2, 14)]), { '1:1': [1, 1], '1:2': [1, 2] });
});

test('specials pair by date only, never by position', () => {
  const videos = [tmdb(0, 1, 10), tmdb(0, 2, 300), tmdb(0, 3, null), tmdb(1, 1, 7)];
  const out = pairVideos(videos, [cin(0, 5, 11), cin(0, 6, 500), cin(0, 7, null), cin(1, 1, 7)], 'tt1', '99');
  assert.deepEqual(out.map((v) => [v.id, v.imdbSeason, v.imdbEpisode, v.absoluteEpisode]),
    [['tt1:0:5', 0, 5, undefined], ['tt1:0:2', undefined, undefined, undefined], ['tt1:0:3', undefined, undefined, undefined], ['tt1:1:1', 1, 1, 1]]);
});

test('specials aired the same day pair by their numbers, or not at all', () => {
  // Breaking Bad: four webisodes on one day, numbered alike on both sides.
  const webisodes = [1, 2, 3, 4].map((e) => tmdb(0, e, 50));
  assert.deepEqual(pairsOf(webisodes, [1, 2, 3, 4, 5].map((e) => cin(0, e, 50))),
    { '0:1': [0, 1], '0:2': [0, 2], '0:3': [0, 3], '0:4': [0, 4] });
  // Two specials on one day under other numbers: no telling which is which.
  assert.deepEqual(pairsOf([tmdb(0, 7, 90), tmdb(0, 8, 90)], [cin(0, 30, 90), cin(0, 31, 90)]), {});
  // One left in the window after the numbered one: still ambiguous when another TMDB special wants it.
  assert.deepEqual(pairsOf([tmdb(0, 16, 90), tmdb(0, 20, 90), tmdb(0, 21, 91)], [cin(0, 16, 90), cin(0, 171, 90)]), { '0:16': [0, 16] });
  // ... and taken when it is the only one either side.
  assert.deepEqual(pairsOf([tmdb(0, 16, 90), tmdb(0, 20, 91)], [cin(0, 16, 90), cin(0, 171, 90)]), { '0:16': [0, 16], '0:20': [0, 171] });
});

test('a daily show pairs each day with its own day, not a neighbour within the window', () => {
  const videos = [1, 2, 3, 4, 5].map((e) => tmdb(1, e, e));
  assert.deepEqual(pairsOf(videos, [1, 2, 3, 4, 5].map((e) => cin(1, e, e))),
    { '1:1': [1, 1], '1:2': [1, 2], '1:3': [1, 3], '1:4': [1, 4], '1:5': [1, 5] });
});

test('a date tie within the minute goes to the same numbers, not the latest of the tied', () => {
  // Изгой (tt27301485): Cinemeta puts S6E4 and stand-ins S7E1..S8E4 on one day, seconds apart;
  // TMDB airs S6E4 that evening and has S7, S8 undated. All nine are as far from it in minutes.
  // A longer run of stand-ins (an anime with seasons announced) passes second 30 of the minute.
  const at = (iso: string | null, season: number, episode: number) => ({ id: `tt1:${season}:${episode}`, season, episode, released: iso });
  for (const [seasons, hour] of [[2, 17], [10, 17], [10, 12]]) {
    const later = Array.from({ length: seasons * 4 }, (_, n) => [7 + Math.floor(n / 4), 1 + (n % 4)]);
    const videos = [
      ...[1, 2, 3, 4].map((e) => at(new Date(Date.UTC(2026, 10, 23 + e * 7, hour)).toISOString(), 6, e)),
      ...later.map(([s, e]) => at(null, s, e)),
    ];
    const cinemeta = [
      ...[1, 2, 3, 4].map((e) => at(new Date(Date.UTC(2026, 10, 23 + e * 7)).toISOString(), 6, e)),
      ...later.map(([s, e], n) => at(new Date(Date.UTC(2026, 11, 21, 0, 0, n + 1)).toISOString(), s, e)),
    ];
    const pairs = pairsOf(videos, cinemeta);
    assert.deepEqual(pairs['6:4'], [6, 4], `${later.length} stand-ins, ${hour}:00`);
    for (const [s, e] of later) assert.deepEqual(pairs[`${s}:${e}`], [s, e]);
  }
});

test('a fallback id that lost its tmdb: prefix gets it back; another IMDb title stays', () => {
  const videos = [tmdb(11, 1, 900, '57041:11:1'), tmdb(2, 1, 800, 'tt9:1:1')];
  const out = pairVideos(videos, [], 'tt1', '99');
  assert.deepEqual(out.map((v) => v.id), ['tmdb:57041:11:1', 'tt9:1:1']);
});

test('an unpaired episode whose id names another Cinemeta episode gets a tmdb: id', () => {
  // TMDB 0:47 has no match, but Cinemeta's 0:47 is the one TMDB 0:50 pairs with.
  const videos = [tmdb(0, 47, 100, 'tt1:0:47'), tmdb(0, 50, 80, 'tt1:0:50'), tmdb(1, 1, 7)];
  const out = pairVideos(videos, [cin(0, 47, 80), cin(1, 1, 7)], 'tt1', '99');
  assert.deepEqual(out.map((v) => v.id), ['tmdb:99:0:47', 'tt1:0:47', 'tt1:1:1']);
  assert.equal(new Set(out.map((v) => v.id)).size, 3);
  // The newest episode, undated at Cinemeta behind a placeholder: no pair, and its id stays.
  const airing = pairVideos([tmdb(1, 1, 0), tmdb(1, 2, 7), tmdb(1, 3, 14)], [cin(1, 1, 0), cin(1, 2, 7), cin(1, 3, null), cin(1, 4, null)], 'tt1', '99');
  assert.deepEqual(airing.map((v) => v.id), ['tt1:1:1', 'tt1:1:2', 'tt1:1:3']);
  assert.equal(airing[2].imdbSeason, undefined);
  // Without the TMDB id it is left as built.
  assert.equal(pairVideos(videos, [cin(0, 47, 80), cin(1, 1, 7)], 'tt1', null)[0].id, 'tt1:0:47');
});

test('the ends of the lists never reach across a match', () => {
  // TMDB splits the premiere in two; Cinemeta has one more undated episode in its tail.
  const videos = [tmdb(1, 1, 0), tmdb(1, 2, 0), tmdb(1, 3, 7), tmdb(1, 4, 14)];
  assert.deepEqual(pairsOf(videos, [cin(1, 1, 0), cin(1, 2, 7), cin(1, 3, null), cin(1, 4, null)]),
    { '1:1': [1, 1], '1:3': [1, 2] });
});

test('thousands of episodes on one date skip the date match rather than make millions of candidates', () => {
  const many = Array.from({ length: 1000 }, (_, e) => tmdb(1, e + 1, 5));
  const started = Date.now();
  // Lists as long pair by position, as with no dates at all; otherwise nothing pairs.
  const even = pairsOf(many, Array.from({ length: 1000 }, (_, e) => cin(1, e + 1, 5)));
  assert.equal(Object.keys(even).length, 1000);
  assert.deepEqual(even['1:777'], [1, 777]);
  assert.deepEqual(pairsOf(many, Array.from({ length: 999 }, (_, e) => cin(1, e + 1, 5))), {});
  assert.ok(Date.now() - started < 500);
});

test('lookUpCinemetaPairs: only TMDB-built series with an IMDb id, on a copy', async () => {
  const metaOf = (imdbId: string) => ({ id: imdbId, imdb_id: imdbId, _tmdbId: '99', type: 'series', _metaProvider: 'tmdb', videos: [tmdb(1, 1, 7, `${imdbId}:1:1`)] });
  const pairs = async (meta: any, fetch: (id: string) => Promise<any>, waitMs = 1000) => (await lookUp([meta], fetch, waitMs))([meta])[0];
  const meta = metaOf('tt101');
  const out = await pairs(meta, async () => ({ videos: [cin(1, 1, 7)] }));
  assert.equal(out.imdbPairs, true);
  assert.equal(out.videos[0].imdbEpisode, 1);
  assert.equal((meta.videos[0] as any).imdbEpisode, undefined);
  assert.equal('imdbPairs' in meta, false);

  const failed = await pairs(metaOf('tt102'), async () => undefined);
  assert.equal(failed.imdbPairs, false);
  assert.equal(failed.videos[0].imdbEpisode, undefined);
  assert.equal((await pairs(metaOf('tt103'), async () => { throw new Error('down'); })).imdbPairs, false);
  // Cinemeta knows the show but no episode pairs: Melange would show none with imdbPairs true.
  const none = await pairs(metaOf('tt106'), async () => ({ videos: [cin(1, 1, 400), cin(1, 2, 407)] }));
  assert.equal(none.imdbPairs, false);
  assert.equal(none.videos[0].absoluteEpisode, 1);
  // Cinemeta slower than the wait: no pairs this time, and a good late answer is not held against it.
  const slow = () => new Promise((r) => setTimeout(r, 60, { videos: [cin(1, 1, 7)] }));
  assert.equal((await pairs(metaOf('tt104'), slow, 10)).imdbPairs, false);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await pairs(metaOf('tt104'), async () => ({ videos: [cin(1, 1, 7)] }))).imdbPairs, true);
  // A title Cinemeta does not know is not asked for again within the hour.
  let tries = 0;
  await pairs(metaOf('tt105'), async () => { tries++; throw new Error('307'); });
  assert.equal((await pairs(metaOf('tt105'), async () => { tries++; return { videos: [] }; })).imdbPairs, false);
  assert.equal(tries, 1);

  let asked = 0;
  const ask = async () => { asked++; return { videos: [] }; };
  for (const other of [{ ...meta, _metaProvider: 'tvdb' }, { ...meta, type: 'movie' }, { ...meta, imdb_id: undefined }, { ...meta, videos: [] }, null]) {
    assert.equal((await lookUp([other], ask))([other])[0], other);
  }
  assert.equal(asked, 0);
});

const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));
const seriesMeta = (imdbId: string, tmdbId: string, videos: any[]) =>
  ({ id: imdbId, imdb_id: imdbId, _tmdbId: tmdbId, type: 'series', _metaProvider: 'tmdb', videos });

test('two-part episodes TVDB joins into one take their pairs from cinemeta-live (The Crimson Rivers)', async () => {
  // v3 has TVDB's 4 episodes a season, TMDB and the streams 8: one part of two pairs, Melange
  // shows 4 episodes (2 in S1) and asks for the wrong ones. cinemeta-live has TMDB's 8.
  const { tmdb: videos, v3, live } = fixture('cinemeta-crimson-rivers.json');
  const asked: string[] = [];
  const fetch = async (_id: string, isLive?: boolean) => { asked.push(isLive ? 'live' : 'v3'); return isLive ? live : v3; };
  const meta = seriesMeta('tt7349016', '82149', videos);
  const [out] = (await lookUp([meta], fetch, 1000))([meta]);
  assert.deepEqual(asked, ['v3', 'live']);
  assert.equal(out.imdbPairs, true);
  assert.equal(out.videos.length, 32);
  assert.deepEqual(out.videos.filter((v: any) => v.id !== `tt7349016:${v.season}:${v.episode}` || v.imdbSeason !== v.season || v.imdbEpisode !== v.episode), []);
});

test('anime v3 pairs in full is not asked of cinemeta-live (The Apothecary Diaries)', async () => {
  // cinemeta-live has TMDB's one season of 60 here: S1E57 would pair with itself, not 3:9.
  const { tmdb: videos, v3 } = fixture('cinemeta-apothecary-diaries.json');
  const asked: string[] = [];
  const fetch = async (_id: string, isLive?: boolean) => { asked.push(isLive ? 'live' : 'v3'); return v3; };
  const meta = seriesMeta('tt26743760', '220542', videos);
  const [out] = (await lookUp([meta], fetch, 1000))([meta]);
  assert.deepEqual(asked, ['v3']);
  const byNumber = (s: number, e: number) => out.videos.find((v: any) => v.season === s && v.episode === e);
  assert.equal(byNumber(1, 57).id, 'tt26743760:3:9');
  assert.equal(byNumber(1, 58).id, 'tt26743760:3:10');
  assert.equal(out.videos.filter((v: any) => v.season > 0 && v.imdbSeason === undefined).length, 0);
});

test('manyHoles: unpaired episodes within Cinemeta\'s dates, not those after its last or not out yet', () => {
  const videos = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(1, e, e * 7));
  // Cinemeta knows nothing past E4: E5..E8 are a tail it has not caught up with, not holes.
  const four = [cin(1, 1, 7), cin(1, 2, 14), cin(1, 3, 21), cin(1, 4, 28)];
  assert.equal(manyHoles(videos, four, cinemetaPairs(videos, four)), false);
  // One Cinemeta episode for two of TMDB's, aired the same day: half without a pair.
  const twoParts = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(1, e, Math.ceil(e / 2) * 14 - 7));
  const joined = [cin(1, 1, 7), cin(1, 2, 21), cin(1, 3, 35), cin(1, 4, 49)];
  assert.equal(manyHoles(twoParts, joined, cinemetaPairs(twoParts, joined)), true);
  // The same with none of it out yet: nothing counts.
  assert.equal(manyHoles(twoParts, joined, new Map(), Date.UTC(2019, 0, 1)), false);
  assert.equal(manyHoles(videos, [], new Map()), false);
});

test('manyHoles: up to HOLES_SHARE of the episodes without a pair is not many', () => {
  const videos = Array.from({ length: 20 }, (_, e) => tmdb(1, e + 1, (e + 1) * 7));
  const cinemeta = videos.map((v) => cin(1, v.episode, (v.episode) * 7));
  const without = (n: number) => new Map([...cinemetaPairs(videos, cinemeta)].slice(n));
  assert.equal(manyHoles(videos, cinemeta, without(Math.floor(20 * HOLES_SHARE))), false);
  assert.equal(manyHoles(videos, cinemeta, without(Math.floor(20 * HOLES_SHARE) + 1)), true);
});

test('lookUpCinemetaPairs: cinemeta-live only for many holes, taken only with more pairs, within the one wait', async () => {
  // TMDB two parts a week, v3 one episode a week: half without a pair. cinemeta-live as TMDB.
  const videos = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(1, e, Math.ceil(e / 2) * 14 - 7, `tt2:1:${e}`));
  const v3 = { videos: [cin(1, 1, 7), cin(1, 2, 21), cin(1, 3, 35), cin(1, 4, 49)] };
  const live = { videos: [1, 2, 3, 4, 5, 6, 7, 8].map((e) => cin(1, e, Math.ceil(e / 2) * 14 - 7)) };
  const run = async (imdbId: string, answer: (isLive: boolean) => Promise<any>, waitMs = 1000) => {
    const asked: boolean[] = [];
    const meta = seriesMeta(imdbId, '99', videos.map((v) => ({ ...v, id: v.id.replace('tt2', imdbId) })));
    const [out] = (await lookUp([meta], (_id, isLive) => { asked.push(Boolean(isLive)); return answer(Boolean(isLive)); }, waitMs))([meta]);
    return { asked, out, paired: out.videos.filter((v: any) => v.imdbSeason !== undefined).length };
  };
  const taken = await run('tt201', async (isLive) => (isLive ? live : v3));
  assert.deepEqual(taken.asked, [false, true]);
  assert.equal(taken.out.imdbPairs, true);
  assert.equal(taken.paired, 8);
  // cinemeta-live no better (the same TVDB layout): v3's pairs.
  const same = await run('tt202', async () => v3);
  assert.deepEqual(same.asked, [false, true]);
  assert.equal(same.paired, 4);
  // cinemeta-live down or empty: v3's pairs, and the title is not taken for unknown.
  const down = await run('tt203', async (isLive) => { if (isLive) throw new Error('503'); return v3; });
  assert.equal(down.paired, 4);
  assert.equal((await run('tt203', async (isLive) => (isLive ? undefined : v3))).paired, 4);
  assert.equal((await run('tt203', async (isLive) => (isLive ? live : v3))).paired, 8);
  // cinemeta-live past the wait (shared with v3's): no answer this time, the late one is cached by the caller.
  const slow = await run('tt204', (isLive) => (isLive ? new Promise((r) => setTimeout(r, 60, live)) : Promise.resolve(v3)), 20);
  assert.equal(slow.out.imdbPairs, false);
  assert.equal(slow.paired, 0);
  // v3 with every episode paired: cinemeta-live is not asked.
  const full = await run('tt205', async () => live);
  assert.deepEqual(full.asked, [false]);
  assert.equal(full.paired, 8);
});

test('preferLive: one rule to ask cinemeta-live and to take it, holes within v3\'s dates on both sides', async () => {
  // TMDB two parts a week, v3 one episode a week: 4 of 8 without a pair. Then 4 more episodes
  // months after v3's last date, which v3 has not caught up with.
  const videos = [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(1, e, Math.ceil(e / 2) * 14 - 7, `tt17:1:${e}`)),
    ...[9, 10, 11, 12].map((e) => tmdb(1, e, 200 + e * 7, `tt17:1:${e}`)),
  ];
  const v3 = [cin(1, 1, 7), cin(1, 2, 21), cin(1, 3, 35), cin(1, 4, 49)];
  const pairs = cinemetaPairs(videos, v3);
  assert.equal(pairs.size, 4);
  // Worth asking, and taken when it fills the holes.
  assert.equal(preferLive(videos, v3, pairs), true);
  const full = videos.map((v) => cin(1, v.episode, Number(v.episode <= 8 ? Math.ceil(v.episode / 2) * 14 - 7 : 200 + v.episode * 7)));
  assert.equal(preferLive(videos, v3, pairs, full), true);
  // More pairs only past v3's dates (v3's layout, and the later four): no hole filled, not taken.
  const later = [...v3, ...[9, 10, 11, 12].map((e, n) => cin(1, 5 + n, 200 + e * 7))];
  assert.equal(cinemetaPairs(videos, later).size > pairs.size, true);
  assert.equal(preferLive(videos, v3, pairs, later), false);
  const asked: boolean[] = [];
  const meta = seriesMeta('tt17', '17', videos);
  const [out] = (await lookUp([meta], async (_id, isLive) => { asked.push(Boolean(isLive)); return { videos: isLive ? later : v3 }; }, 1000))([meta]);
  assert.deepEqual(asked, [false, true]);
  assert.equal(out.videos.filter((v: any) => v.imdbSeason !== undefined).length, 4);
  // v3 with more regular seasons than TMDB (anime cours): neither asked nor taken.
  const cours = [cin(1, 1, 7), cin(2, 1, 21), cin(2, 2, 35), cin(2, 3, 49)];
  assert.equal(preferLive(videos, cours, cinemetaPairs(videos, cours)), false);
  assert.equal(preferLive(videos, cours, cinemetaPairs(videos, cours), full), false);
});

test('anime v3 splits into more seasons than TMDB keeps v3\'s pairs, holes or not', async () => {
  // TMDB one season of 26 with 3 recaps as regular episodes (E7, E16, E22); TVDB puts the recaps
  // in season 0 and splits the rest into two cours, 13 and 10. 3 of 26 without a pair is above
  // HOLES_SHARE, and cinemeta-live (TMDB's copy) pairs all 26 with themselves: the wrong layout.
  const recaps = [7, 16, 22];
  const videos = Array.from({ length: 26 }, (_, i) => tmdb(1, i + 1, (i + 1) * 7, `tt3:1:${i + 1}`));
  const regular = videos.filter((v) => !recaps.includes(v.episode));
  const v3 = { videos: [
    ...regular.map((v, i) => cin(i < 13 ? 1 : 2, i < 13 ? i + 1 : i - 12, v.episode * 7)),
    ...recaps.map((e, i) => cin(0, i + 1, e * 7)),
  ] };
  const live = { videos: videos.map((v) => cin(1, v.episode, v.episode * 7)) };
  assert.equal(manyHoles(videos, v3.videos, cinemetaPairs(videos, v3.videos)), true);
  const asked: boolean[] = [];
  const meta = seriesMeta('tt3', '3', videos);
  const [out] = (await lookUp([meta], async (_id, isLive) => { asked.push(Boolean(isLive)); return isLive ? live : v3; }, 1000))([meta]);
  assert.deepEqual(asked, [false]);
  const byNumber = (e: number) => out.videos.find((v: any) => v.season === 1 && v.episode === e);
  assert.equal(byNumber(14).id, 'tt3:1:13');
  assert.equal(byNumber(15).id, 'tt3:2:1');
  assert.equal(byNumber(26).id, 'tt3:2:10');
});

// kitsu-imdb as id-mapper has it, for the tests: TMDB season -> IMDb title.
const titlesBySeason = (bySeason: Record<number, string>) => {
  const calls: number[] = [];
  const titlesOf = async (_meta: any, episodes: { season: number; episode: number }[]) => {
    calls.push(episodes.length);
    return new Map(episodes.filter((e) => bySeason[e.season]).map((e) => [`${e.season}:${e.episode}`, bySeason[e.season]]));
  };
  return { titlesOf, calls };
};
const cinemetaOf = (titles: Record<string, any>) => {
  const asked: string[] = [];
  const fetch = async (imdbId: string, isLive?: boolean) => { asked.push(isLive ? `live:${imdbId}` : imdbId); return titles[isLive ? `live:${imdbId}` : imdbId]; };
  return { fetch, asked };
};

test('an anime tail IMDb keeps as another title pairs in that title (Bleach: Thousand-Year Blood War)', async () => {
  // TMDB: S1 366 + S2 50 (TYBW). v3 of tt0434665 has 16 seasons and no TYBW; IMDb has it as
  // tt14986406, S1-S4 13/13/14/10. kitsu-imdb leads TMDB S2 there.
  const { tmdb: videos, v3, tybw } = fixture('cinemeta-bleach.json');
  const { titlesOf } = titlesBySeason({ 1: 'tt0434665', 2: 'tt14986406' });
  const { fetch, asked } = cinemetaOf({ tt0434665: v3, tt14986406: tybw });
  const meta = seriesMeta('tt0434665', '30984', videos);
  const [out] = (await lookUp([meta], fetch, 1000, titlesOf))([meta]);
  assert.deepEqual(asked, ['tt0434665', 'tt14986406']);
  assert.equal(out.imdbPairs, true);
  assert.equal('imdbTail' in out, false);
  const tail = out.videos.filter((v: any) => v.season === 2);
  assert.equal(tail.length, 50);
  assert.deepEqual(tail.filter((v: any) => v.tailImdbId !== 'tt14986406' || v.id !== `tt14986406:${v.tailImdbSeason}:${v.tailImdbEpisode}`), []);
  // Melange 0.81.0 reads imdbSeason/imdbEpisode as a pair in the series' own title: a tail has none.
  assert.deepEqual(tail.filter((v: any) => 'imdbSeason' in v || 'imdbEpisode' in v || 'imdbId' in v), []);
  const perSeason: Record<number, number> = {};
  for (const v of tail) perSeason[v.tailImdbSeason] = (perSeason[v.tailImdbSeason] || 0) + 1;
  assert.deepEqual(perSeason, { 1: 13, 2: 13, 3: 14, 4: 10 });
  const e30 = tail.find((v: any) => v.episode === 30);
  const { title: _t, released: _r, ...e30Fields } = e30;
  assert.deepEqual(e30Fields,
    { season: 2, episode: 30, id: 'tt14986406:3:4', tailImdbId: 'tt14986406', tailImdbSeason: 3, tailImdbEpisode: 4, absoluteEpisode: 396 });
  // The series' own pairs are as before, without the fields.
  const own = out.videos.filter((v: any) => v.season === 1);
  assert.equal(own.filter((v: any) => v.imdbSeason === undefined || 'tailImdbId' in v).length, 0);
  assert.equal(own.find((v: any) => v.episode === 366).id.startsWith('tt0434665:16:'), true);
});

test('Cardcaptor Sakura: Clear Card (TMDB S4) pairs in tt6279576 S1', async () => {
  const { tmdb: videos, v3, clearCard } = fixture('cinemeta-cardcaptor-sakura.json');
  const { titlesOf } = titlesBySeason({ 1: 'tt0221735', 2: 'tt0221735', 3: 'tt0221735', 4: 'tt6279576' });
  const { fetch } = cinemetaOf({ tt0221735: v3, tt6279576: clearCard });
  const meta = seriesMeta('tt0221735', '35790', videos);
  const [before] = (await lookUp([meta], fetch, 1000))([meta]);
  const [out] = (await lookUp([meta], fetch, 1000, titlesOf))([meta]);
  const s4 = out.videos.filter((v: any) => v.season === 4);
  assert.equal(s4.length, 22);
  assert.deepEqual(s4.map((v: any) => v.id), s4.map((v: any) => `tt6279576:1:${v.episode}`));
  assert.equal(s4.every((v: any) => v.tailImdbId === 'tt6279576' && v.tailImdbSeason === 1 && v.tailImdbEpisode === v.episode && !('imdbSeason' in v)), true);
  // Seasons 1-3 as without the tail.
  const strip = (v: any) => ({ id: v.id, imdbSeason: v.imdbSeason, imdbEpisode: v.imdbEpisode, absoluteEpisode: v.absoluteEpisode });
  assert.deepEqual(out.videos.filter((v: any) => v.season < 4).map(strip), before.videos.filter((v: any) => v.season < 4).map(strip));
  assert.equal(before.videos.filter((v: any) => v.season === 4 && v.imdbSeason !== undefined).length, 0);
});

test('a tail kitsu-imdb leads to the same title (Lupin III), or to a title Cinemeta does not know, stays as it was', async () => {
  const videos = [1, 2, 3, 4, 5, 6].map((e) => tmdb(e <= 3 ? 1 : 2, e <= 3 ? e : e - 3, e * 7, `tt7:${e <= 3 ? 1 : 2}:${e <= 3 ? e : e - 3}`));
  // Cinemeta of the series has season 1 only: season 2 without a pair.
  const v3 = { videos: [cin(1, 1, 7), cin(1, 2, 14), cin(1, 3, 21)].map((v) => ({ ...v, id: v.id.replace('tt1', 'tt7') })) };
  const plain = async () => { const meta = seriesMeta('tt7', '7', videos); return (await lookUp([meta], async () => v3, 1000))([meta])[0]; };
  const before = await plain();
  // Lupin III: kitsu-imdb names the series' own title for the episodes without a pair.
  const same = cinemetaOf({ tt7: v3 });
  const meta = seriesMeta('tt7', '7', videos);
  const [lupin] = (await lookUp([meta], same.fetch, 1000, titlesBySeason({ 2: 'tt7' }).titlesOf))([meta]);
  assert.deepEqual(same.asked, ['tt7']);
  assert.deepEqual(lupin, before);
  // A title Cinemeta does not know (no answer): not asked again within the hour.
  const empty = cinemetaOf({ tt7: v3, tt8: undefined });
  const twice = async () => (await lookUp([meta], empty.fetch, 1000, titlesBySeason({ 2: 'tt8' }).titlesOf))([meta])[0];
  assert.deepEqual(await twice(), before);
  assert.deepEqual(await twice(), before);
  assert.deepEqual(empty.asked, ['tt7', 'tt8', 'tt7']);
});

test('a show without a tail is not looked up; a tail past the wait stays unpaired, the own pairs stay', async () => {
  const videos = [1, 2, 3, 4].map((e) => tmdb(1, e, e * 7, `tt9:1:${e}`));
  const v3 = { videos: [1, 2, 3, 4].map((e) => ({ ...cin(1, e, e * 7), id: `tt9:1:${e}` })) };
  const { titlesOf, calls } = titlesBySeason({ 1: 'tt10' });
  const meta = seriesMeta('tt9', '9', videos);
  const [full] = (await lookUp([meta], async () => v3, 1000, titlesOf))([meta]);
  assert.deepEqual(calls, []);
  assert.equal(full.videos.filter((v: any) => v.imdbSeason !== undefined && !('tailImdbId' in v)).length, 4);
  assert.equal('imdbTail' in full, false);
  // Episodes not out yet are no tail either.
  const later = [...videos, tmdb(2, 1, 100000, 'tt9:2:1')];
  const metaLater = seriesMeta('tt9', '9', later);
  await lookUp([metaLater], async () => v3, 1000, titlesOf);
  assert.deepEqual(calls, []);
  // The other title's Cinemeta later than the one wait: the tail without pairs, as before.
  const tailed = [...videos, ...[1, 2].map((e) => tmdb(2, e, 100 + e * 7, `tt11:2:${e}`))];
  const own = { videos: v3.videos.map((v) => ({ ...v, id: v.id.replace('tt9', 'tt11') })) };
  const other = { videos: [cin(1, 1, 107), cin(1, 2, 114)] };
  const slow = (id: string) => (id === 'tt11' ? Promise.resolve(own) : new Promise((r) => setTimeout(r, 60, other)));
  const metaTail = seriesMeta('tt11', '11', tailed);
  const [late] = (await lookUp([metaTail], slow, 20, titlesBySeason({ 2: 'tt12' }).titlesOf))([metaTail]);
  assert.equal(late.imdbPairs, true);
  assert.equal(late.videos.filter((v: any) => v.season === 1 && v.imdbSeason !== undefined).length, 4);
  assert.equal(late.videos.filter((v: any) => v.season === 2 && (v.imdbSeason !== undefined || 'tailImdbId' in v)).length, 0);
  // Marked, so that Melange holds the meta a minute rather than an hour.
  assert.equal(late.imdbTail, 'late');
  await new Promise((r) => setTimeout(r, 80));
  // The late answer is no failure: the next request pairs the tail.
  const [next] = (await lookUp([metaTail], slow, 200, titlesBySeason({ 2: 'tt12' }).titlesOf))([metaTail]);
  assert.deepEqual(next.videos.filter((v: any) => v.season === 2).map((v: any) => v.id), ['tt12:1:1', 'tt12:1:2']);
  assert.equal('imdbTail' in next, false);
});

test('the tail is paired before cinemeta-live is weighed: live pairing it with itself does not win', async () => {
  // v3 of tt13: S1 E1-4 and a later S2 E1 (week 20); TMDB S2 E1-4 (weeks 5-8) is IMDb's tt14.
  // v3 alone leaves 4 of 8 within its dates without a pair, cinemeta-live (TMDB's copy) pairs all
  // 8 with themselves; v3 with the tail pairs 8 too, and the tail goes to tt14.
  const videos = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(e <= 4 ? 1 : 2, e <= 4 ? e : e - 4, e * 7, `tt13:${e <= 4 ? 1 : 2}:${e <= 4 ? e : e - 4}`));
  const v3 = { videos: [...[1, 2, 3, 4].map((e) => cin(1, e, e * 7)), cin(2, 1, 140)].map((v) => ({ ...v, id: v.id.replace('tt1', 'tt13') })) };
  const live = { videos: [1, 2, 3, 4, 5, 6, 7, 8].map((e) => ({ ...cin(e <= 4 ? 1 : 2, e <= 4 ? e : e - 4, e * 7), id: videos[e - 1].id })) };
  const sequel = { videos: [1, 2, 3, 4].map((e) => ({ ...cin(1, e, (e + 4) * 7), id: `tt14:1:${e}` })) };
  assert.equal(manyHoles(videos, v3.videos, cinemetaPairs(videos, v3.videos)), true);
  const { fetch } = cinemetaOf({ tt13: v3, 'live:tt13': live, tt14: sequel });
  const meta = seriesMeta('tt13', '13', videos);
  const [withoutTail] = (await lookUp([meta], fetch, 1000))([meta]);
  assert.equal(withoutTail.videos.find((v: any) => v.season === 2 && v.episode === 1).id, 'tt13:2:1');
  const [out] = (await lookUp([meta], fetch, 1000, titlesBySeason({ 2: 'tt14' }).titlesOf))([meta]);
  assert.deepEqual(out.videos.filter((v: any) => v.season === 2).map((v: any) => [v.id, v.tailImdbId]),
    [1, 2, 3, 4].map((e) => [`tt14:1:${e}`, 'tt14']));
  assert.deepEqual(out.videos.filter((v: any) => v.season === 1).map((v: any) => v.id), [1, 2, 3, 4].map((e) => `tt13:1:${e}`));
});

test('cinemeta-live winning drops a late tail\'s mark: no tail is looked for in its layout', async () => {
  // As above, but the tail's title answers past the wait, so v3 alone weighs against cinemeta-live.
  const videos = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(e <= 4 ? 1 : 2, e <= 4 ? e : e - 4, e * 7, `tt17:${e <= 4 ? 1 : 2}:${e <= 4 ? e : e - 4}`));
  const v3 = { videos: [...[1, 2, 3, 4].map((e) => cin(1, e, e * 7)), cin(2, 1, 140)].map((v) => ({ ...v, id: v.id.replace('tt1', 'tt17') })) };
  const live = { videos: [1, 2, 3, 4, 5, 6, 7, 8].map((e) => ({ ...cin(e <= 4 ? 1 : 2, e <= 4 ? e : e - 4, e * 7), id: videos[e - 1].id })) };
  const sequel = { videos: [1, 2, 3, 4].map((e) => ({ ...cin(1, e, (e + 4) * 7), id: `tt18:1:${e}` })) };
  const fetch = (id: string, isLive?: boolean): Promise<any> =>
    isLive ? Promise.resolve(live) : id === 'tt18' ? new Promise((r) => setTimeout(r, 60, sequel)) : Promise.resolve(v3);
  const meta = seriesMeta('tt17', '17', videos);
  const [out] = (await lookUp([meta], fetch, 20, titlesBySeason({ 2: 'tt18' }).titlesOf))([meta]);
  assert.deepEqual(out.videos.filter((v: any) => v.season === 2).map((v: any) => [v.id, v.tailImdbId]),
    [1, 2, 3, 4].map((e) => [`tt17:2:${e}`, undefined]));
  assert.equal('imdbTail' in out, false);
  await new Promise((r) => setTimeout(r, 80));
});

test('a tail pairs in a title only when one of its dates matches: as many episodes years later are no pairs', async () => {
  // fillGaps alone would pair the four by position: the lists are as long.
  const videos = [1, 2, 3, 4, 5, 6, 7, 8].map((e) => tmdb(e <= 4 ? 1 : 2, e <= 4 ? e : e - 4, e * 7, `tt15:${e <= 4 ? 1 : 2}:${e <= 4 ? e : e - 4}`));
  const v3 = { videos: [1, 2, 3, 4].map((e) => ({ ...cin(1, e, e * 7), id: `tt15:1:${e}` })) };
  const other = { videos: [1, 2, 3, 4].map((e) => ({ ...cin(1, e, 3 * 365 + (e + 4) * 7), id: `tt16:1:${e}` })) };
  const { fetch, asked } = cinemetaOf({ tt15: v3, tt16: other });
  const meta = seriesMeta('tt15', '15', videos);
  const [out] = (await lookUp([meta], fetch, 1000, titlesBySeason({ 2: 'tt16' }).titlesOf))([meta]);
  assert.deepEqual(asked, ['tt15', 'tt16']);
  assert.deepEqual(out.videos.filter((v: any) => v.season === 2).map((v: any) => [v.id, v.tailImdbId]),
    [1, 2, 3, 4].map((e) => [`tt15:2:${e}`, undefined]));
  assert.equal('imdbTail' in out, false);
});

test('kitsuImdbTitles asks Kitsu strictly: an episode past the last Kitsu entry is in no title', async () => {
  // Without strict, id-mapper puts such an episode in the last entry, and its title.
  const stubs: Record<string, any> = {
    './id-mapper': {
      resolveKitsuEpisodeFromTmdb: async (_t: number, _s: number, _e: number, _c: any, strict?: boolean) => (strict ? null : { kitsuId: 1 }),
      getKitsuToImdbMapping: () => ({ imdb_id: 'tt20' }),
    },
    './animeEpisodeIds': { positive: (n: any) => Number(n) || null, mayBeAnime: () => true },
  };
  const saved: Record<string, any> = {};
  for (const [name, exports] of Object.entries(stubs)) {
    const path = require.resolve(name);
    saved[path] = require.cache[path];
    require.cache[path] = { id: path, filename: path, loaded: true, exports } as any;
  }
  try {
    const { kitsuImdbTitles } = require('./kitsuImdbTitles');
    const titles = await kitsuImdbTitles({})(seriesMeta('tt19', '19', []), [{ season: 2, episode: 1 }]);
    assert.equal(titles.size, 0);
  } finally {
    for (const [path, held] of Object.entries(saved)) { if (held) require.cache[path] = held; else delete require.cache[path]; }
  }
});
