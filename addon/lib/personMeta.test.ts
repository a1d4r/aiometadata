/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/personMeta.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

// TMDB and the card builder are swapped for fixtures before the modules load them.
const calls: any[] = [];
let tmdb: { person: Record<string, any>; movies: any; shows: any } = { person: {}, movies: {}, shows: {} };
const stub = (file: string, exports: any) => {
  const id = require.resolve(path.join(__dirname, file));
  require.cache[id] = { id, filename: id, loaded: true, exports } as any;
};
stub('getTmdb', {
  personInfo: async ({ id, language }: any) => {
    calls.push(['person', id, language]);
    return tmdb.person[language] ?? null;
  },
  personMovieCredits: async () => tmdb.movies,
  personTvCredits: async () => tmdb.shows,
});
// Full metas: the title's meta, or a light card for one whose meta does not build.
const NO_META = new Set(['tmdb:603']);
stub('titleCards', {
  creditCards: async (_config: any, rows: any[]) => rows.map((row) => ({ ...row })),
  titleCards: async (_config: any, _uuid: string, rows: any[], full: boolean) =>
    rows.map((row) => (full && !NO_META.has(row.id) ? { id: row.id, type: row.type, name: row.name, runtime: '1h', _votes: row._votes } : { ...row, light: true })),
});
stub('getCache', { projectMetaForCatalogCache: ({ _votes, ...meta }: any) => meta });
const RATINGS: Record<string, string> = { tt0108778: '8.9' };
stub('imdbRatings', {  // read through imdbRatingOnly
  getImdbRatingStrings: async (ids: string[]) => new Map(ids.filter((id) => RATINGS[id]).map((id) => [id, RATINGS[id]])),
});

const { personMeta, rankTmdbCredits, personCatalogMetas } = require('./personMeta');
const { normalizeTmdbPersonCreditsForCache, normalizeTmdbPersonForCache } = require('./tmdbCacheNormalizers');

const RU = { language: 'ru-RU' };
const person = (biography: string) => ({ id: 14408, name: 'Мэттью Перри', biography, known_for_department: 'Acting' });

beforeEach(() => {
  calls.length = 0;
  delete process.env.PERSON_CREDITS_LIMIT;
  tmdb = { person: { 'ru-RU': person('Американский актёр.') }, movies: { cast: [], crew: [] }, shows: { cast: [], crew: [] } };
});

test('a guest spot on a long-running show goes below the person’s own show', async () => {
  tmdb.shows.cast = [
    { id: 456, name: 'Симпсоны', first_air_date: '1989-12-17', vote_count: 10000, character: 'Steve Smith (voice)', episode_count: 1 },
    { id: 1668, name: 'Друзья', first_air_date: '1994-09-22', vote_count: 8000, character: 'Chandler Bing', episode_count: 236 },
  ];
  tmdb.movies.cast = [{ id: 2668, title: '17 снова', release_date: '2009-04-17', vote_count: 5000, character: 'Mike O’Donnell (Adult)' }];
  const meta = await personMeta(RU, 'tmdb:14408');
  assert.deepEqual(meta.credits.map((c: any) => c.name), ['Друзья', '17 снова', 'Симпсоны']);
  const friends = meta.credits[0];
  assert.equal(friends.role, 'Chandler Bing');
  assert.equal(friends.episodes, 236);
  assert.deepEqual(friends.personTypes, ['Actor']);
  // a movie has no episode count, and is not a guest spot
  assert.equal(meta.credits[1].episodes, undefined);
  assert.equal(meta.knownFor, 'Actor');
});

test('the role puts the character first, then the director’s chair before a producer credit, without repeats', async () => {
  tmdb.shows.cast = [{ id: 1396, name: 'Во все тяжкие', first_air_date: '2008-01-20', vote_count: 15000, character: 'Walter White', episode_count: 62 }];
  tmdb.shows.crew = [
    { id: 1396, name: 'Во все тяжкие', first_air_date: '2008-01-20', vote_count: 15000, job: 'Producer', department: 'Production', episode_count: 16 },
    { id: 1396, name: 'Во все тяжкие', first_air_date: '2008-01-20', vote_count: 15000, job: 'Director', department: 'Directing', episode_count: 3 },
    { id: 1396, name: 'Во все тяжкие', first_air_date: '2008-01-20', vote_count: 15000, job: 'Director', department: 'Directing', episode_count: 3 },
  ];
  const [show] = (await personMeta(RU, 'tmdb:17419')).credits;
  assert.equal(show.role, 'Walter White, Director');
  assert.deepEqual(show.personTypes, ['Actor', 'Producer', 'Director']);
  assert.equal(show.episodes, 62);
});

test('a director’s films take their job as the role', async () => {
  tmdb.movies.crew = [
    { id: 329865, title: 'Прибытие', release_date: '2016-11-10', vote_count: 19000, job: 'Director', department: 'Directing' },
    { id: 329865, title: 'Прибытие', release_date: '2016-11-10', vote_count: 19000, job: 'Screenplay', department: 'Writing' },
  ];
  const [film] = (await personMeta(RU, 'tmdb:137427')).credits;
  assert.equal(film.role, 'Director, Screenplay');
  assert.deepEqual(film.personTypes, ['Director', 'Writer']);
});

test('playing themselves gives no role and drops the title, as before', async () => {
  tmdb.shows.cast = [{ id: 1, name: 'Шоу', first_air_date: '2000-01-01', vote_count: 10, character: 'Himself', episode_count: 4 }];
  assert.deepEqual((await personMeta(RU, 'tmdb:14408')).credits, []);
});

test('an empty biography falls back to English and says so', async () => {
  tmdb.person['ru-RU'] = person('');
  tmdb.person['en-US'] = person('Maxime Gaudette is a Canadian actor.');
  const meta = await personMeta(RU, 'tmdb:88592');
  assert.equal(meta.description, 'Maxime Gaudette is a Canadian actor.');
  assert.equal(meta.descriptionLang, 'en');
  assert.deepEqual(calls.map((c) => c[2]), ['ru-RU', 'en-US']);
});

test('a biography in the asked language takes no second request and no language mark', async () => {
  const meta = await personMeta(RU, 'tmdb:137427');
  assert.equal(meta.description, 'Американский актёр.');
  assert.equal(meta.descriptionLang, undefined);
  assert.deepEqual(calls.map((c) => c[2]), ['ru-RU']);
});

test('no biography in either language leaves both out', async () => {
  tmdb.person['ru-RU'] = person('');
  tmdb.person['en-US'] = person('');
  const meta = await personMeta(RU, 'tmdb:1');
  assert.equal(meta.description, undefined);
  assert.equal(meta.descriptionLang, undefined);
});

test('an English config asks once', async () => {
  tmdb.person['en-US'] = person('');
  await personMeta({ language: 'en-US' }, 'tmdb:1');
  assert.equal(calls.length, 1);
});

test('the filmography is cut after ranking, so a guest spot is what falls off', () => {
  process.env.PERSON_CREDITS_LIMIT = '2';
  const guest = { type: 'series', name: 'guest', _votes: 900, _episodes: 1 };
  const credits = [guest, { type: 'movie', name: 'a', _votes: 10 }, { type: 'series', name: 'b', _votes: 5, _episodes: 3 }];
  assert.deepEqual(rankTmdbCredits(credits).map((c: any) => c.name), ['a', 'b']);
});

test('the filmography is cut at 100 by default', () => {
  const credits = Array.from({ length: 150 }, (_, i) => ({ type: 'movie', name: String(i), _votes: i }));
  const ranked = rankTmdbCredits(credits);
  assert.equal(ranked.length, 100);
  assert.equal(ranked[0].name, '149');
});

test('the credits cache keeps the episode count', () => {
  const normalized = normalizeTmdbPersonCreditsForCache({ id: 1, cast: [{ id: 1, name: 'x', episode_count: 7, credit_id: 'c' }], crew: [] });
  assert.deepEqual(normalized.cast, [{ id: 1, name: 'x', episode_count: 7 }]);
});

test('a credit carries the IMDb rating of its title, as a catalog tile does', async () => {
  tmdb.shows.cast = [{ id: 1668, name: 'Друзья', first_air_date: '1994-09-22', vote_count: 8000, character: 'Chandler Bing', episode_count: 236 }];
  tmdb.movies.cast = [{ id: 2668, title: '17 снова', release_date: '2009-04-17', vote_count: 5000, vote_average: 6.4, character: 'Mike' }];
  const { creditCards } = require('./titleCards');
  const cards = (rows: any[]) => rows.map((row) => ({ ...row, ...(row.name === 'Друзья' ? { _imdbId: 'tt0108778' } : {}) }));
  require.cache[require.resolve('./titleCards')]!.exports.creditCards = async (_c: any, rows: any[]) => cards(rows);
  try {
    const meta = await personMeta(RU, 'tmdb:14408');
    assert.equal(meta.credits.find((c: any) => c.name === 'Друзья').imdbRating, '8.9');
    // no IMDb id or no rating: no field, and not TMDB's vote_average under an IMDb name
    assert.equal('imdbRating' in meta.credits.find((c: any) => c.name === '17 снова'), false);
  } finally {
    require.cache[require.resolve('./titleCards')]!.exports.creditCards = creditCards;
  }
});

const films = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, title: `Фильм ${i}`, release_date: '2000-01-01', vote_count: 1000 - i, character: `Role ${i}` }));

test('the person catalog pages one kind in the order of meta/person', async () => {
  tmdb.movies.cast = films(25);
  tmdb.shows.cast = [{ id: 1668, name: 'Друзья', first_air_date: '1994-09-22', vote_count: 8000, character: 'Chandler Bing', episode_count: 236 }];
  const meta = await personMeta(RU, 'tmdb:14408');
  const order = meta.credits.filter((c: any) => c.type === 'movie').map((c: any) => c.name);
  const first = await personCatalogMetas('u', RU, 'movie', 'tmdb:14408', 0);
  const second = await personCatalogMetas('u', RU, 'movie', 'tmdb:14408', 20);
  assert.equal(first.length, 20);
  assert.equal(second.length, 5);
  assert.deepEqual([...first, ...second].map((m: any) => m.name), order);
  assert.equal(first[0].runtime, '1h');
  assert.equal(first[0].role, 'Role 0');
  assert.deepEqual(first[0].personTypes, ['Actor']);
  assert.deepEqual(await personCatalogMetas('u', RU, 'movie', 'tmdb:14408', 40), []);
  const [friends] = await personCatalogMetas('u', RU, 'series', 'tmdb:14408', 0);
  assert.equal(friends.name, 'Друзья');
  assert.equal(friends.episodes, 236);
  assert.equal(friends.role, 'Chandler Bing');
});

test('a credit whose meta does not build keeps its place as a light card', async () => {
  tmdb.movies.cast = [
    { id: 603, title: 'Матрица', release_date: '1999-03-31', vote_count: 9000, character: 'Neo' },
    { id: 604, title: 'Матрица: Перезагрузка', release_date: '2003-05-15', vote_count: 8000, character: 'Neo' },
  ];
  const metas = await personCatalogMetas('u', RU, 'movie', 'tmdb:14408', 0);
  assert.deepEqual(metas.map((m: any) => [m.name, !!m.light]), [['Матрица', true], ['Матрица: Перезагрузка', false]]);
  assert.equal(metas[0].role, 'Neo');
});

test('the person catalog takes tmdb:<id> of a movie or series only', async () => {
  assert.equal(await personCatalogMetas('u', RU, 'movie', 'tvdb:1', 0), null);
  assert.equal(await personCatalogMetas('u', RU, 'movie', 'tt0108778', 0), null);
  assert.equal(await personCatalogMetas('u', RU, 'anime', 'tmdb:14408', 0), null);
  tmdb.person = {};
  assert.equal(await personCatalogMetas('u', RU, 'movie', 'tmdb:14408', 0), null);
});

describe('the first paragraph of Wikipedia', () => {
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  const answer = (reply: (signal: AbortSignal) => any) => {
    globalThis.fetch = (async (url: string, options: any) => { asked.push(url); return reply(options.signal); }) as any;
  };
  const text = (value: any) => new Response(JSON.stringify({ text: value }));
  const withId = (biography: string) => ({ ...person(biography), external_ids: { wikidata_id: 'Q1' } });

  beforeEach(() => {
    asked.length = 0;
    process.env.SUGGEST_URL = 'http://suggest:8080/';
    tmdb.person['ru-RU'] = withId('Рос в Оттаве.\n\nГлавные награды:\nНет');
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.SUGGEST_URL;
  });

  test('goes before the Russian text of TMDB', async () => {
    answer(() => text('Мэттью Перри — актёр.'));
    const meta = await personMeta(RU, 'tmdb:14408');
    assert.equal(meta.description, 'Мэттью Перри — актёр.\n\nРос в Оттаве.\n\nГлавные награды:\nНет');
    assert.deepEqual(asked, ['http://suggest:8080/wikipedia/Q1.json']);
  });

  test('stands alone in place of the English text, and is not marked English', async () => {
    tmdb.person['ru-RU'] = withId('');
    tmdb.person['en-US'] = person('A Canadian actor.');
    answer(() => text('Мэттью Перри — актёр.'));
    const meta = await personMeta(RU, 'tmdb:14408');
    assert.deepEqual([meta.description, meta.descriptionLang], ['Мэттью Перри — актёр.', undefined]);
  });

  test('no article, a failure or an answer that is late leaves the page as it was', async () => {
    tmdb.person['ru-RU'] = withId('');
    tmdb.person['en-US'] = person('A Canadian actor.');
    for (const reply of [
      () => text(''), () => text(null), () => new Response('<html>'), () => new Response('{}', { status: 503 }),
      () => { throw new Error('refused'); },
      (signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ]) {
      answer(reply);
      const started = Date.now();
      const meta = await personMeta(RU, 'tmdb:14408');
      assert.deepEqual([meta.description, meta.descriptionLang], ['A Canadian actor.', 'en']);
      assert.ok(Date.now() - started < 1500);
    }
    assert.equal(asked.length, 6);
  });

  test('is not asked without an id of Wikidata, for another language or with no service', async () => {
    answer(() => text('x'));
    tmdb.person['en-US'] = withId('An actor.');
    await personMeta({ language: 'en-US' }, 'tmdb:14408');
    process.env.SUGGEST_URL = '';
    await personMeta(RU, 'tmdb:14408');
    process.env.SUGGEST_URL = 'http://suggest:8080';
    for (const id of [null, '../metrics', 'Q0']) {
      tmdb.person['ru-RU'] = { ...person('Текст.'), external_ids: { wikidata_id: id } };
      assert.equal((await personMeta(RU, 'tmdb:14408')).description, 'Текст.');
    }
    assert.deepEqual(asked, []);
  });

  test('TMDB’s text loses the sentences it begins with that repeat the paragraph, and nothing else', () => {
    const { withoutRepeat } = require('./personBio');
    const wiki = 'Владимир Валентинович Меньшов — советский и российский актёр театра, кино и телевидения, кинорежиссёр, сценарист, педагог; народный артист РСФСР (1989), лауреат премии «Оскар» (1981).';
    for (const [text, left] of [
      ['Владимир Валентинович Меньшов - советский и российский актёр театра, кинорежиссёр. Родился в Баку. Народный артист РСФСР (1989).', 'Родился в Баку. Народный артист РСФСР (1989).'],
      ['💥Владимир Меньшов. Родился в Баку.', 'Родился в Баку.'],
      ['Меньшов Владимир Валентинович\n\nРодился в Баку.', 'Родился в Баку.'],
      ['Влади\u0301мир Меньшов (17 сентября 1939, Баку — 5 июля 2021) — Cоветский актер. Народный артист РСФСР (1.02.1989).', ''],
      // News of any kind keeps the sentence and all after it.
      ['Владимир Меньшов - заслуженный артист РСФСР (1989). Народный артист РСФСР.', null],
      ['Народный артист РСФСР (1984). Родился в Баку.', null],
      ['Владимир Меньшов (настоящее имя Иван Петров) — российский актёр.', null],
      ['Владимир Меньшов (узб. Vladimir Menshov) — актёр.', null],
      ['Владимир Валентинович Меньшов — советский и российский актёр театра, кинорежиссёр, продюсер.', null],
      ['Владимир Меньшов (Петров; род. 1 мая 1940, Омск) — актёр.', null],
      ['Владимир Меньшов\r\n\r\nРодился в Баку.', 'Родился в Баку.'],
      ['Родился\u2028в Баку\rи жил там', 'Родился\nв Баку\nи жил там'],
      ['Владимир Меньшов\n(Иван Петров)\n\nРодился в Баку.', null],
      ['Народный артист:\nРСФСР', null],
      ['Родился в Баку. Владимир Меньшов — актёр.', null],
      ['', ''],
    ]) assert.equal(withoutRepeat(text, wiki), left ?? text, text!);
    const started = Date.now();
    for (const long of ['Имя Имя. '.repeat(20000), 'Имя' + ' '.repeat(1e5) + 'x', 'Имя (1900' + ' '.repeat(1e5) + 'я)', '(12 '.repeat(30000)]) withoutRepeat(long, 'Имя — актёр.');
    assert.ok(Date.now() - started < 1000);
  });

  test('the cached person keeps the id', () => {
    assert.deepEqual(normalizeTmdbPersonForCache(withId('')).external_ids, { wikidata_id: 'Q1' });
  });
});
