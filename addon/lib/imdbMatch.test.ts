/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/imdbMatch.test.ts
 *
 * Titles and IMDb answers are those of the measurement of 19.11.2026 (melange-vps reports/imdb-match.md).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imdbmatch-'));
process.env.IMDB_MATCH_FILE = path.join(dir, 'imdbmatch.sqlite');

import {
  factsOf,
  findAgrees,
  matchTitle,
  nextRow,
  numbersOf,
  parseSuggestions,
  personKey,
  romanize,
  titleOf,
  tmdbIdForMatchedImdb,
  withImdbIds,
  type Deps,
  type ExternalId,
  type DatasetsClient,
  datasetIds,
  type KpClient,
  kpIds,
  mappingIds,
  migrate,
  type Row,
  type Suggestion,
} from './imdbMatch';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-19T12:00:00Z');

const cast = (...names: string[]) => ({ cast: names.map((name) => ({ name, original_name: name })) });

const krasota = {
  original_name: 'Красота', name: 'Beauty', original_language: 'ru', origin_country: ['RU'],
  first_air_date: '2026-10-30', external_ids: { imdb_id: null },
  aggregate_credits: cast('Маргарита Дьяченкова', 'Дмитрий Мазуров', 'Some One'),
};

const sg = (id: string, l: string, qid: string, y: number | undefined, s: string) => ({ id, l, qid, y, s });

const ANSWERS: Record<string, any> = {
  krasota: { d: [
    sg('tt34829929', 'Krasota', 'tvSeries', 2026, 'Dmitriy Mazurov, Margarita Dyachenkova'),
    sg('tt14867770', 'Krasota nebesnaya', 'tvMiniSeries', 2021, 'Artyom Karasev, Anna Nemchenko'),
    sg('tt36022730', 'Ukradennaya krasota', 'tvMiniSeries', 2025, 'Anna Bachalova, Stanislav Belyaev'),
  ] },
  beauty: { d: [sg('tt33517752', 'The Beauty', 'tvSeries', 2026, 'Evan Peters, Anthony Ramos')] },
  'odna doma 3': { d: [
    sg('tt33440439', 'Odna doma. Velikolepnaya pyatyorka', 'movie', 2024, 'Vitaliya Kornienko, Anastasiya Panina'),
    sg('tt37931876', 'Ne odna doma 3. Vypusknoy', 'movie', 2026, 'Arman Davtyan, Grigoriy Dudnik'),
  ] },
  tt31811424: { d: [sg('tt31811424', 'Tochka nol', 'tvSeries', 2024, 'Marina Aleksandrova, Konstantin Beloshapka')] },
  'tochka nol': { d: [sg('tt31811424', 'Tochka nol', 'tvSeries', 2024, 'Marina Aleksandrova, Konstantin Beloshapka')] },
  gornolyzhka: { d: [sg('tt38493359', 'Gornolyzhka', 'tvSeries', undefined, 'Oleg Taktarov, Polina Maksimova')] },
  // IMDb's entries of ids other sources give (reports/imdb-scraper-2026-12-20.md).
  tt34412103: { d: [sg('tt34412103', 'Bayan bool', 'movie', 2023, 'Aleksandr Kuznetsov, Erdenebileg Ganbold')] },
  tt27251639: { d: [sg('tt27251639', 'Menshee zlo', 'movie', 2022, 'Polina Agureeva, Viktor Dobronravov')] },
  tt30700692: { d: [sg('tt30700692', 'Menshee zlo', 'tvMiniSeries', 2023, 'Viktor Dobronravov, Aleksey Rozin')] },
  tt13207736: { d: [sg('tt13207736', 'Monster', 'tvSeries', 2022, 'Evan Peters, Charlie Hunnam')] },
  tt15462626: { d: [sg('tt15462626', 'Boney M: The Greatest Hits', 'tvSpecial', 2001, '')] },
  tt33517752: { d: [sg('tt33517752', 'The Beauty', 'tvSeries', 2026, 'Evan Peters, Anthony Ramos')] },
  tt0000002: { d: [sg('tt0000002', 'Bayan bool 2', 'movie', 2024, '')] },
  tt0000003: { d: [sg('tt0000003', 'Bayan bool', 'movie', 2023, 'Aleksandr Kuznetsov')] },
  // IMDb answers an id it does not have with fuzzy titles, not an empty list.
  tt99999998: { d: [sg('tt9999999', 'Something', 'movie', 2023, '')] },
};

function deps(details: any, found: Record<string, any> = {}, calls: string[] = [], others: ExternalId[] = [], datasets: string | null = null): Deps {
  return {
    details: async () => details,
    find: async (id) => found[id] ?? { movie_results: [], tv_results: [] },
    suggest: async (query) => {
      calls.push(query);
      return parseSuggestions(ANSWERS[query] ?? { d: [] });
    },
    externalIds: async () => ({ ids: others, partial: false }),
    datasetIds: async () => ({ ids: datasets ? [{ imdb: datasets, via: 'datasets' }] : [], partial: false }),
  };
}

const kholop = {
  original_title: 'Баян боол', title: 'Kholop. Once Upon a Time in Mongolia', original_language: 'mn', origin_country: ['MN'],
  release_date: '2023-03-03', credits: cast('Aleksandr Kuznetsov'),
};
const menshee = {
  original_name: 'Меньшее зло', name: 'The Lesser Evil', original_language: 'ru', origin_country: ['RU'],
  first_air_date: '2022-06-03', aggregate_credits: cast('Алексей Розин', 'Виктор Добронравов'),
};
const borden = {
  original_name: 'Monster: The Lizzie Borden Story', name: 'Monster: The Lizzie Borden Story', original_language: 'en',
  origin_country: ['US'], first_air_date: '2026-10-01', aggregate_credits: cast('Ella Beatty'),
};

describe('names and numbers', () => {
  test('Russian is romanized as IMDb does', () => {
    assert.equal(romanize('Новороссия. Потёмкин'), 'novorossiya. potyomkin');
    assert.equal(romanize('Хозяин Москвы'), 'khozyain moskvy');
    assert.equal(romanize('Центурия'), 'tsenturiya');
  });

  test('romanizations of one name meet', () => {
    assert.equal(personKey('Дмитрий Мазуров'), personKey('Dmitriy Mazurov'));
    assert.equal(personKey('Маргарита Дьяченкова'), personKey('Margarita Dyachenkova'));
    assert.equal(personKey('Alexander Boyarskiy'), personKey('Aleksandr Boyarsky'));
    assert.equal(personKey('Milos Bikovic'), personKey('Miloš Biković'));
    assert.notEqual(personKey('Dmitriy Mazurov'), personKey('Dmitriy Kulichkov'));
    assert.equal(personKey('Madonna'), null);
  });

  test('numbers of a title', () => {
    assert.equal(numbersOf('Одна дома 3'), '3');
    assert.equal(numbersOf('Odna doma. Velikolepnaya pyatyorka'), '');
    assert.equal(numbersOf('16 лет и 9 месяцев'), numbersOf('16 let i 9 mesyatsev'));
    assert.equal(numbersOf('Рейс 0314'), '314');
  });

  test('a query is cut to the 200 characters IMDb takes', () => {
    const long = factsOf('movie', '1', { original_title: 'а'.repeat(300), original_language: 'ru' });
    assert.equal(long.queries[0].length, 200);
  });

  test('an answer without its list is IMDb turning us away, not a miss', () => {
    assert.throws(() => parseSuggestions(''), /payload/);
    assert.throws(() => parseSuggestions({}), /payload/);
    assert.deepEqual(parseSuggestions({ d: [{ id: 'nm1', l: 'x', qid: 'movie' }] }), []);
  });
});

describe('matchTitle', () => {
  test('Krasota is tt34829929, not FX\'s The Beauty', async () => {
    const calls: string[] = [];
    assert.deepEqual(await matchTitle('tv', '318158', deps(krasota, {}, calls)), { imdb: 'tt34829929', via: 'match', reason: null, year: 2026 });
    assert.deepEqual(calls, ['krasota', 'beauty']);
  });

  test('a sequel with the same cast is not the title: Одна дома 3 is not part 2', async () => {
    const details = {
      original_title: 'Одна дома 3', title: 'Home Alone 3', original_language: 'ru', origin_country: ['RU'],
      release_date: '2025-11-27', credits: cast('Виталия Корниенко', 'Анастасия Панина'),
    };
    assert.equal((await matchTitle('movie', '1586338', deps(details))).reason, 'no-candidate');
  });

  test('an IMDb id TMDB links to another title is left alone', async () => {
    const details = {
      original_name: 'Точка ноль', name: 'Point Zero', original_language: 'ru', origin_country: ['RU'],
      first_air_date: '2024-04-04', aggregate_credits: cast('Марина Александрова'),
    };
    const found = { tt31811424: { movie_results: [], tv_results: [{ id: 260667 }] } };
    assert.equal((await matchTitle('tv', '250838', deps(details, found))).reason, 'conflict');
    const same = { tt31811424: { movie_results: [], tv_results: [{ id: 250838 }] } };
    assert.equal((await matchTitle('tv', '250838', deps(details, same))).imdb, 'tt31811424');
    assert.equal(findAgrees('movie', '250838', same.tt31811424), false);
  });

  test('an IMDb id TMDB has on an empty duplicate of the title is the title\'s', async () => {
    const title = (date = '2024-04-04', ...names: string[]) => ({
      original_name: 'Точка ноль', name: 'Point Zero', original_language: 'ru', origin_country: ['RU'],
      first_air_date: date, aggregate_credits: cast(...names),
    });
    const match = async (ours: any, linked: Record<string, any>, others: ExternalId[] = []) => {
      const found = { tt31811424: {
        movie_results: Object.keys(linked).filter((k) => k.startsWith('movie:')).map((k) => ({ id: Number(k.slice(6)) })),
        tv_results: Object.keys(linked).filter((k) => k.startsWith('tv:')).map((k) => ({ id: Number(k.slice(3)) })),
      } };
      const d = deps(ours, found, [], others);
      return matchTitle('tv', '250838', { ...d, details: async (kind, id) => (id === '250838' ? ours : linked[`${kind}:${id}`]) });
    };
    const ours = title('2024-04-04', 'Марина Александрова');
    const empty = { name: 'Tochka nol', aggregate_credits: { cast: [] } };
    assert.deepEqual(await match(ours, { 'tv:260667': empty }), { imdb: 'tt31811424', via: 'duplicate', reason: null, year: 2024 });
    assert.equal((await match(ours, { 'tv:260667': null })).via, 'duplicate', 'TMDB has removed the duplicate');
    assert.equal((await match(ours, { 'movie:1': { credits: { cast: [] } } })).via, 'duplicate', 'of the other kind');
    // An entry with a cast is a title of its own, and one is enough; a name personKey cannot read counts.
    assert.equal((await match(ours, { 'tv:260667': empty, 'movie:1': { credits: cast('Cher') } })).reason, 'conflict');
    // Another source's id, a title not Russian: the same.
    const foreign = (details: any) => ({ ...details, original_language: 'it', origin_country: ['IT'] });
    const kp: ExternalId[] = [{ imdb: 'tt31811424', via: 'kp' }];
    assert.equal((await match(foreign(ours), { 'tv:260667': empty }, kp)).via, 'duplicate');
    // A year off (a sequel), another number in the title, or no actor in common: the link stands.
    assert.equal((await match(foreign(title('2025-01-01', 'Марина Александрова')), { 'tv:260667': empty }, kp)).reason, 'conflict');
    assert.equal((await match(title('2025-01-01', 'Марина Александрова'), { 'tv:260667': empty })).reason, 'conflict');
    const numbered = { ...ours, original_name: 'Точка ноль 2', name: 'Point Zero 2' };
    assert.equal((await match(foreign(numbered), { 'tv:260667': empty }, kp)).reason, 'conflict');
    assert.equal((await match(foreign(title('2024-04-04', 'Some One')), { 'tv:260667': empty }, kp)).reason, 'conflict');
  });

  test('a series not out on IMDb needs both its actors', async () => {
    const details = (...names: string[]) => ({
      original_name: 'Горнолыжка', name: 'Ski Resort', original_language: 'ru', origin_country: ['RU'],
      first_air_date: '2026-12-01', aggregate_credits: cast(...names),
    });
    assert.equal((await matchTitle('tv', '321273', deps(details('Олег Тактаров', 'Полина Максимова')))).imdb, 'tt38493359');
    assert.equal((await matchTitle('tv', '321273', deps(details('Олег Тактаров')))).reason, 'no-candidate');
  });

  test('two candidates that fit are a doubt', async () => {
    const answers = { d: [
      sg('tt1', 'Krasota', 'tvSeries', 2026, 'Dmitriy Mazurov'),
      sg('tt2', 'Krasota', 'tvMiniSeries', 2025, 'Margarita Dyachenkova'),
    ] };
    const d = { ...deps(krasota), suggest: async () => parseSuggestions(answers) };
    assert.equal((await matchTitle('tv', '318158', d)).reason, 'ambiguous');
  });

  test('the kind and the year must agree', async () => {
    const answers = { d: [
      sg('tt1', 'Krasota', 'movie', 2026, 'Dmitriy Mazurov, Margarita Dyachenkova'),
      sg('tt2', 'Krasota', 'tvSeries', 2023, 'Dmitriy Mazurov, Margarita Dyachenkova'),
    ] };
    const d = { ...deps(krasota), suggest: async () => parseSuggestions(answers) };
    assert.equal((await matchTitle('tv', '318158', d)).reason, 'no-candidate');
  });

  test('TMDB\'s own id wins, and titles not Russian or without a cast are not looked up', async () => {
    const calls: string[] = [];
    assert.deepEqual(await matchTitle('tv', '1', deps({ ...krasota, external_ids: { imdb_id: 'tt0000001' } }, {}, calls)),
      { imdb: 'tt0000001', via: 'tmdb', reason: null, year: 2026 });
    assert.equal((await matchTitle('tv', '1', deps({ ...krasota, original_language: 'en', origin_country: ['US'] }, {}, calls))).reason, 'not-russian');
    assert.equal((await matchTitle('tv', '1', deps({ ...krasota, aggregate_credits: { cast: [] } }, {}, calls))).reason, 'no-cast');
    assert.deepEqual(calls, []);
  });

  test('IMDb or TMDB down is an error, not a miss', async () => {
    const d = { ...deps(krasota), suggest: async () => parseSuggestions('<html>') };
    await assert.rejects(matchTitle('tv', '318158', d));
  });
});

describe('matchTitle: ids other sources give', () => {
  test('a title of any language takes the id Kinopoisk gives, checked on IMDb', async () => {
    const calls: string[] = [];
    const others: ExternalId[] = [{ imdb: 'tt34412103', via: 'kp' }, { imdb: 'tt34412103', via: 'kp' }];
    assert.deepEqual(await matchTitle('movie', '1237078', deps(kholop, {}, calls, others)),
      { imdb: 'tt34412103', via: 'kp', reason: null, year: 2023 });
    assert.deepEqual(calls, ['tt34412103'], 'no title query: the title is not Russian');
    const concert = { title: 'Boney M: The Greatest Hits', original_title: 'Boney M: The Greatest Hits', original_language: 'en', release_date: '2001-01-01' };
    assert.equal((await matchTitle('movie', '156018', deps(concert, {}, [], [{ imdb: 'tt15462626', via: 'mappings' }]))).via, 'mappings',
      'a concert TMDB keeps as a movie is a TV special on IMDb');
  });

  test('an id of another kind or year is no one\'s: a film for a mini-series, an anthology for its later season', async () => {
    assert.deepEqual(await matchTitle('tv', '299939', deps(borden, {}, [], [{ imdb: 'tt13207736', via: 'kp' }])),
      { imdb: null, via: null, reason: 'mismatch', year: 2026 });
    const film = { ...menshee, aggregate_credits: { cast: [] } };
    assert.equal((await matchTitle('tv', '229156', deps(film, {}, [], [{ imdb: 'tt27251639', via: 'kp' }]))).reason, 'mismatch');
    assert.equal((await matchTitle('tv', '1', deps({ ...borden, first_air_date: '' }, {}, [], [{ imdb: 'tt13207736', via: 'kp' }]))).reason,
      'mismatch', 'a title without a year is a doubt');
  });

  test('sources naming different ids of the kind and year, or another one than the Russian match, are a doubt', async () => {
    const two: ExternalId[] = [{ imdb: 'tt34412103', via: 'kp' }, { imdb: 'tt0000002', via: 'mappings' }];
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, {}, [], two))).reason, 'disputed');
    assert.equal((await matchTitle('tv', '318158', deps(krasota, {}, [], [{ imdb: 'tt33517752', via: 'kp' }]))).reason, 'disputed');
    assert.deepEqual(await matchTitle('tv', '318158', deps(krasota, {}, [], [{ imdb: 'tt34829929', via: 'mappings' }])),
      { imdb: 'tt34829929', via: 'match', reason: null, year: 2026 }, 'a source agreeing with the match');
    const four: ExternalId[] = ['tt1', 'tt2', 'tt3', 'tt4'].map((imdb) => ({ imdb, via: 'kp' as const }));
    const calls: string[] = [];
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, {}, calls, four))).reason, 'disputed');
    assert.deepEqual(calls, [], 'too many ids are not asked about');
  });

  test('an id not of the kind or year, or one IMDb does not have, disputes nothing', async () => {
    const wrong: ExternalId[] = [{ imdb: 'tt34412103', via: 'kp' }, { imdb: 'tt99999998', via: 'kp' }];
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, {}, [], wrong))).imdb, 'tt34412103');
    assert.deepEqual(await matchTitle('tv', '318158', deps(krasota, {}, [], [{ imdb: 'tt27251639', via: 'kp' }])),
      { imdb: 'tt34829929', via: 'match', reason: null, year: 2026 }, 'a film Kinopoisk names does not take the match away');
  });

  test('a Russian title the match misses takes the id another source gives; TMDB linking it elsewhere is a conflict', async () => {
    const calls: string[] = [];
    const lesser = menshee;
    const got = await matchTitle('tv', '229156', deps(lesser, {}, calls, [{ imdb: 'tt30700692', via: 'mappings' }]));
    assert.deepEqual(got, { imdb: 'tt30700692', via: 'mappings', reason: null, year: 2022 });
    assert.deepEqual(calls, ['menshee zlo', 'the lesser evil', 'tt30700692']);
    const found = { tt34412103: { movie_results: [{ id: 5 }], tv_results: [] } };
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, found, [], [{ imdb: 'tt34412103', via: 'kp' }]))).reason, 'conflict');
  });

  test('a source down is an error, not a miss, and nothing else is asked', async () => {
    let asked = 0;
    const d = { ...deps(kholop), details: async () => { asked++; return kholop; }, externalIds: async () => { throw new Error('kp timed out'); } };
    await assert.rejects(matchTitle('movie', '1237078', d));
    assert.equal(asked, 0);
  });

  test('a miss while kp had not looked the title up yet is partial', async () => {
    const d = { ...deps(kholop), externalIds: async () => ({ ids: [], partial: true }) };
    assert.deepEqual(await matchTitle('movie', '1237078', d), { imdb: null, via: null, reason: 'not-russian', year: 2023, partial: true });
  });
});

describe('matchTitle: IMDb\'s datasets', () => {
  test('an id only the datasets give needs an actor in common, when TMDB has a cast', async () => {
    assert.deepEqual(await matchTitle('movie', '1237078', deps(kholop, {}, [], [], 'tt34412103')),
      { imdb: 'tt34412103', via: 'datasets', reason: null, year: 2023 });
    const noOne = { ...kholop, credits: cast('Somebody Else') };
    assert.equal((await matchTitle('movie', '1237078', deps(noOne, {}, [], [], 'tt34412103'))).reason, 'mismatch', 'a namesake of the year');
    const concert = { title: 'Boney M: The Greatest Hits', original_title: 'Boney M: The Greatest Hits', original_language: 'en', release_date: '2001-01-01' };
    assert.equal((await matchTitle('movie', '156018', deps(concert, {}, [], [], 'tt15462626'))).via, 'datasets', 'no cast at TMDB: name and year');
  });

  test('another source naming the same id needs no actor; naming another one is a doubt', async () => {
    const noOne = { ...kholop, credits: cast('Somebody Else') };
    assert.equal((await matchTitle('movie', '1237078', deps(noOne, {}, [], [{ imdb: 'tt34412103', via: 'kp' }], 'tt34412103'))).via, 'kp');
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, {}, [], [{ imdb: 'tt34412103', via: 'kp' }], 'tt0000003'))).reason,
      'disputed');
    assert.equal((await matchTitle('movie', '1237078', deps(kholop, {}, [], [{ imdb: 'tt34412103', via: 'kp' }], 'tt0000002'))).via,
      'kp', 'a namesake of the datasets without an actor in common disputes nothing');
  });

  test('the datasets are asked after TMDB, and not when TMDB has the id', async () => {
    let asked = 0;
    const d = { ...deps({ ...kholop, external_ids: { imdb_id: 'tt0000009' } }), datasetIds: async () => { asked++; return { ids: [], partial: false }; } };
    assert.equal((await matchTitle('movie', '1', d)).via, 'tmdb');
    assert.equal(asked, 0);
  });
});

describe('datasetIds', () => {
  const facts = factsOf('movie', '1237078', kholop);
  const client = (reply: () => Response, sent: any[] = []): DatasetsClient => ({
    url: 'http://imdbds:8080',
    fetch: (async (url: string, init: any) => { sent.push([url, JSON.parse(init.body)]); return reply(); }) as any,
  });
  const json = (body: any, status = 200) => () => new Response(JSON.stringify(body), { status });

  test('the one title by the names and the year', async () => {
    const sent: any[] = [];
    assert.deepEqual(await datasetIds(facts, client(json({ imdb: 'tt34412103' }), sent)),
      { ids: [{ imdb: 'tt34412103', via: 'datasets' }], partial: false });
    assert.deepEqual(sent, [['http://imdbds:8080/lookup', { type: 'movie', year: 2023, names: ['Баян боол', 'Kholop. Once Upon a Time in Mongolia'] }]]);
    assert.deepEqual(await datasetIds(facts, client(json({ imdb: null }))), { ids: [], partial: false });
  });

  test('down, without an index or refusing is nothing, not partial; no URL or no year asks nothing', async () => {
    assert.deepEqual(await datasetIds(facts, client(json({ error: 'no index yet' }, 503))), { ids: [], partial: false });
    assert.deepEqual(await datasetIds(facts, client(json({ error: 'year' }, 400))), { ids: [], partial: false });
    assert.deepEqual(await datasetIds(facts, { ...client(json({})), fetch: (async () => { throw new TypeError('fetch failed'); }) as any }),
      { ids: [], partial: false });
    const sent: any[] = [];
    assert.deepEqual(await datasetIds(facts, { ...client(json({}), sent), url: '' }), { ids: [], partial: false });
    assert.deepEqual(await datasetIds(factsOf('movie', '1', { ...kholop, release_date: '' }), client(json({}), sent)), { ids: [], partial: false });
    assert.equal(sent.length, 0);
  });
});

describe('kpIds and mappingIds', () => {
  const client = (reply: () => Response, stored: string | null | undefined, sent: any[] = []): KpClient => ({
    url: 'http://kp:8080/',
    fetch: (async (url: string, init: any) => { sent.push([url, JSON.parse(init.body)]); return reply(); }) as any,
    storedKpId: () => stored,
  });
  const json = (body: any, status = 200) => () => new Response(JSON.stringify(body), { status });

  test('kp\'s answer, with the stored kpId sent along', async () => {
    const sent: any[] = [];
    const got = await kpIds('movie', '1237078', client(json({ alloha: ['tt34412103', 'nm1', 5], kpu: ['tt34412103'] }), '5009001', sent));
    assert.deepEqual(got, { ids: [{ imdb: 'tt34412103', via: 'kp' }, { imdb: 'tt34412103', via: 'kp' }], partial: false });
    assert.deepEqual(sent, [['http://kp:8080/imdb', { type: 'movie', tmdb: 1237078, kp: 5009001 }]]);
  });

  test('a title kp has not looked up yet is partial; no kp, nothing', async () => {
    const sent: any[] = [];
    assert.deepEqual(await kpIds('tv', '1', client(json({ alloha: [], kpu: [] }), undefined, sent)), { ids: [], partial: true });
    assert.deepEqual(sent[0][1], { type: 'tv', tmdb: 1 });
    assert.deepEqual(await kpIds('tv', '1', client(json({}), null)), { ids: [], partial: false });
    assert.deepEqual(await kpIds('tv', '1', { ...client(json({}), null), url: '' }), { ids: [], partial: false });
  });

  test('kp failing throws', async () => {
    await assert.rejects(kpIds('tv', '1', client(json({ error: 'not found' }, 404), null)), /kp status 404/);
    await assert.rejects(kpIds('tv', '1', client(json({ error: 'bad' }, 400), null)), (error: any) => error.status === 400);
    await assert.rejects(kpIds('tv', '1', { ...client(json({}), null), fetch: (async () => { throw new TypeError('fetch failed'); }) as any }),
      /kp network error/);
  });

  test('the id mappings by TMDB id and kind', () => {
    const asked: any[] = [];
    const lookup = ((id: string, type: string) => { asked.push([id, type]); return { imdbId: id === '1' ? 'tt0000001' : null } as any; }) as any;
    assert.deepEqual(mappingIds('tv', '1', lookup), { ids: [{ imdb: 'tt0000001', via: 'mappings' }], partial: false });
    assert.deepEqual(mappingIds('movie', '2', lookup), { ids: [], partial: false });
    assert.deepEqual(asked, [['1', 'series'], ['2', 'movie']]);
    assert.deepEqual(mappingIds('tv', '1', (() => { throw new Error('ID mappings not initialized'); }) as any), { ids: [], partial: true },
      'mappings not loaded: the rest goes on, a miss is tried again soon');
  });
});

describe('nextRow', () => {
  const match: Row = { k: 'tmdb:tv:1', imdb: 'tt1', via: 'match', reason: null, checked_at: NOW - 40 * DAY, expires_at: NOW - DAY, last_access: NOW - DAY };

  test('a match survives a check that finds nothing, but not TMDB linking the id elsewhere', () => {
    const kept = nextRow('tmdb:tv:1', match, { imdb: null, via: null, reason: 'no-candidate', year: 2026 }, NOW);
    assert.equal(kept.imdb, 'tt1');
    assert.equal(kept.expires_at, NOW + 30 * DAY);
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: null, via: null, reason: 'conflict', year: 2026 }, NOW).imdb, null);
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: 'tt2', via: 'tmdb', reason: null, year: 2026 }, NOW).imdb, 'tt2');
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: null, via: null, reason: 'disputed', year: 2026 }, NOW).imdb, null);
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: null, via: null, reason: 'not-russian', year: 2026 }, NOW).imdb, null);
  });

  test('a guess that replaces another guess is a doubt, TMDB\'s own id is not', () => {
    const got = nextRow('tmdb:tv:1', match, { imdb: 'tt2', via: 'kp', reason: null, year: 2026 }, NOW);
    assert.deepEqual([got.imdb, got.reason], [null, 'disputed']);
    assert.equal(nextRow('tmdb:tv:1', { ...match, via: 'kp' }, { imdb: 'tt2', via: 'match', reason: null, year: 2026 }, NOW).imdb, null);
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: 'tt1', via: 'kp', reason: null, year: 2026 }, NOW).imdb, 'tt1', 'the same id');
    assert.equal(nextRow('tmdb:tv:1', match, { imdb: 'tt2', via: 'tmdb', reason: null, year: 2026 }, NOW).imdb, 'tt2');
  });

  test('a partial miss is tried again within the hour', () => {
    assert.equal(nextRow('k', undefined, { imdb: null, via: null, reason: 'not-russian', year: 2019, partial: true }, NOW).expires_at, NOW + 3_600_000);
  });

  test('an id another source gave survives a check that finds nothing', () => {
    const kp: Row = { ...match, via: 'kp' };
    for (const reason of ['not-russian', 'mismatch', 'no-candidate'] as const) {
      assert.equal(nextRow('tmdb:tv:1', kp, { imdb: null, via: null, reason, year: 2026 }, NOW).imdb, 'tt1', reason);
    }
    assert.equal(nextRow('tmdb:tv:1', kp, { imdb: null, via: null, reason: 'conflict', year: 2026 }, NOW).imdb, null);
  });

  test('a new title is tried again sooner than an old one', () => {
    assert.equal(nextRow('k', undefined, { imdb: null, via: null, reason: 'no-candidate', year: 2025 }, NOW).expires_at, NOW + 3 * DAY);
    assert.equal(nextRow('k', undefined, { imdb: null, via: null, reason: 'no-candidate', year: 2019 }, NOW).expires_at, NOW + 30 * DAY);
    assert.equal(nextRow('k', undefined, { imdb: null, via: null, reason: 'not-russian', year: 2026 }, NOW).expires_at, NOW + 3 * DAY,
      'another source may give a new title an id soon, whatever its language');
  });
});

describe('titleOf', () => {
  test('TMDB titles without an IMDb id only', () => {
    assert.deepEqual(titleOf({ type: 'series', id: 'tmdb:318158', imdb_id: null }), { k: 'tmdb:tv:318158', kind: 'tv', id: '318158' });
    assert.deepEqual(titleOf({ type: 'movie', id: 'x', _tmdbId: '5' }), { k: 'tmdb:movie:5', kind: 'movie', id: '5' });
    assert.equal(titleOf({ type: 'series', id: 'tmdb:1', imdb_id: 'tt1' }), null);
    assert.equal(titleOf({ type: 'series', id: 'tt1', _tmdbId: '1' }), null);
    assert.equal(titleOf({ type: 'series', id: 'kitsu:1' }), null);
    assert.equal(titleOf({ type: 'other', id: 'tmdb:1' }), null);
  });
});

describe('migrate', () => {
  test('misses stored before new sources are checked again, once a version, but not one taken off by hand', () => {
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE imdb_match (k TEXT PRIMARY KEY, imdb TEXT, via TEXT, reason TEXT,
      checked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_access INTEGER NOT NULL)`);
    const put = db.prepare('INSERT INTO imdb_match VALUES (?, ?, ?, ?, 0, ?, 0)');
    put.run('tmdb:movie:1', null, null, 'not-russian', NOW + DAY);
    put.run('tmdb:tv:2', 'tt2', 'match', null, NOW + DAY);
    put.run('tmdb:tv:3', null, null, 'rejected', 4102444800000);
    migrate(db);
    put.run('tmdb:movie:4', null, null, 'no-candidate', NOW + DAY);
    migrate(db);
    assert.deepEqual(db.prepare('SELECT k, expires_at FROM imdb_match ORDER BY k').all(), [
      { k: 'tmdb:movie:1', expires_at: 0 }, { k: 'tmdb:movie:4', expires_at: NOW + DAY },
      { k: 'tmdb:tv:2', expires_at: NOW + DAY }, { k: 'tmdb:tv:3', expires_at: 4102444800000 }]);
    assert.equal(db.pragma('user_version', { simple: true }), 3);
    db.pragma('user_version = 1');
    migrate(db);
    const expires = (k: string) => db.prepare('SELECT expires_at FROM imdb_match WHERE k = ?').get(k).expires_at;
    assert.equal(expires('tmdb:movie:4'), 0, 'version 1 to 2: the datasets');
    db.prepare(`UPDATE imdb_match SET expires_at = ? WHERE k = 'tmdb:movie:4'`).run(NOW + DAY);
    put.run('tmdb:tv:5', null, null, 'conflict', NOW + DAY);
    db.pragma('user_version = 2');
    migrate(db);
    assert.deepEqual([expires('tmdb:movie:4'), expires('tmdb:tv:5')], [NOW + DAY, 0], 'version 2 to 3: the conflicts alone');
    db.close();
  });
});

describe('withImdbIds and tmdbIdForMatchedImdb', () => {
  test('a meta waits for a new title, tiles do not; the IMDb id then opens the TMDB title', async () => {
    const tile = { type: 'series', id: 'tmdb:318158', _tmdbId: '318158', imdb_id: null, name: 'Красота' };
    let asked = 0;
    const d: Deps = { ...deps(krasota), details: async () => { asked++; await new Promise((r) => setTimeout(r, 30)); return krasota; } };

    const tiles = [tile, { type: 'series', id: 'tt0903747', imdb_id: 'tt0903747' }];
    const first = await withImdbIds(tiles, {}, false, d);
    assert.equal(first, tiles);
    assert.equal(tmdbIdForMatchedImdb('series', 'tt34829929'), null);

    const [meta] = await withImdbIds([tile], {}, true, d);
    assert.equal(meta.imdb_id, 'tt34829929');
    assert.equal(tile.imdb_id, null);
    assert.equal(asked, 1);

    const later = await withImdbIds(tiles, {}, false, d);
    assert.equal(later[0].imdb_id, 'tt34829929');
    assert.equal(later[1], tiles[1]);
    assert.equal(asked, 1);

    assert.equal(tmdbIdForMatchedImdb('series', 'tt34829929'), 'tmdb:318158');
    process.env.IMDB_MATCH = '0';
    assert.equal(tmdbIdForMatchedImdb('series', 'tt34829929'), null);
    assert.equal(await withImdbIds(tiles, {}, true, d), tiles);
    delete process.env.IMDB_MATCH;
    assert.equal(tmdbIdForMatchedImdb('movie', 'tt34829929'), null);
    assert.equal(tmdbIdForMatchedImdb('series', 'tt0903747'), null);
    assert.equal(tmdbIdForMatchedImdb('series', 'tmdb:318158'), null);
  });

  test('an id TMDB gave is put on tiles but does not reroute a meta', async () => {
    const own = { ...krasota, external_ids: { imdb_id: 'tt7777777' } };
    const [meta] = await withImdbIds([{ type: 'series', id: 'tmdb:5', imdb_id: null }], {}, true, deps(own));
    assert.equal(meta.imdb_id, 'tt7777777');
    assert.equal(tmdbIdForMatchedImdb('series', 'tt7777777'), null);
  });

  test('an id Kinopoisk gave is put on the title and reroutes a meta, as a match does', async () => {
    const d = deps(kholop, {}, [], [{ imdb: 'tt34412103', via: 'kp' }]);
    const [meta] = await withImdbIds([{ type: 'movie', id: 'tmdb:1237078', imdb_id: null }], {}, true, d);
    assert.equal(meta.imdb_id, 'tt34412103');
    assert.equal(tmdbIdForMatchedImdb('movie', 'tt34412103'), 'tmdb:1237078');
  });

  test('an IMDb id matched to two TMDB titles of a kind goes to neither', async () => {
    const twin = { ...krasota, external_ids: {} };
    const tiles = [{ type: 'series', id: 'tmdb:7', imdb_id: null }, { type: 'series', id: 'tmdb:8', imdb_id: null }];
    const first = await withImdbIds([tiles[0]], {}, true, deps(twin));
    assert.equal(first[0], tiles[0]);
    assert.equal(tmdbIdForMatchedImdb('series', 'tt34829929'), null);
    await withImdbIds([tiles[1]], {}, true, deps(twin));
    assert.equal(await withImdbIds(tiles, {}, false, deps(twin)), tiles);
    // The first match (tmdb:318158 above) is withheld too.
    const [krasotaTile] = await withImdbIds([{ type: 'series', id: 'tmdb:318158', imdb_id: null }], {}, false, deps(krasota));
    assert.equal(krasotaTile.imdb_id, null);
  });

  test('a meta moves its title ahead of the tiles queued before it', async () => {
    const order: string[] = [];
    const slow: Deps = {
      ...deps({ ...krasota, original_language: 'en', origin_country: ['US'] }),
      details: async (_kind, id) => { order.push(id); await new Promise((r) => setTimeout(r, 20)); return { original_language: 'en' }; },
    };
    const tiles = Array.from({ length: 8 }, (_, n) => ({ type: 'series', id: `tmdb:${200 + n}`, imdb_id: null }));
    await withImdbIds(tiles, {}, false, slow);
    await withImdbIds([tiles[7]], {}, true, slow);
    // Two were running already; the meta's title is next.
    assert.equal(order.indexOf('207'), 2);
  });

  test('failures leave the tiles as they are', async () => {
    const tiles = [{ type: 'series', id: 'tmdb:6', imdb_id: null }];
    const down: Deps = { ...deps(krasota), details: async () => { throw new Error('down'); } };
    assert.equal(await withImdbIds(tiles, {}, true, down), tiles);
  });
});

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
