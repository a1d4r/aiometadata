/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/episodeText.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { episodeName, seasonsLackingText, withEnglishText, latestAiredLacksText } from './episodeText';

const ep = (episode_number: number, name: string, overview: string, air_date: string | null = '2026-11-20', season_number = 1) =>
  ({ season_number, episode_number, name, overview, air_date });

// tv/220542 season 1 as TMDB gave it on 29.11.2026: episode 57 aired on 27.11 and has an empty ru-RU translation.
const russian = [{ season_number: 1, episodes: [
  ep(56, 'Конопля и верования', 'Маомао, Жэньши и Башань по пути в Западную столицу.'),
  ep(57, 'Эпизод 57', '', '2026-11-27'),
  ep(58, 'Эпизод 58', '', '2026-12-04'),
] }];
const english = [{ season_number: 1, episodes: [
  ep(56, 'Hemp and Folk Religion', 'On the way to the Western Capital.'),
  ep(57, 'Problems Accumulate', 'Maomao arrives at the Western Capital.', '2026-11-27'),
  ep(58, 'Episode 58', '', '2026-12-04'),
] }];

const airedBefore = (day: string) => (episode: any) =>
  episode.air_date && episode.air_date <= day ? Date.parse(episode.air_date) : null;

test('the placeholder of TMDB is not a name', () => {
  assert.equal(episodeName({ name: 'Эпизод 57' }), '');
  assert.equal(episodeName({ name: ' episode 3 ' }), '');
  assert.equal(episodeName({ name: '' }), '');
  assert.equal(episodeName({}), '');
  assert.equal(episodeName({ name: 'Эпизод 57: Начало' }), 'Эпизод 57: Начало');
  assert.equal(episodeName({ name: ' Пилот ' }), 'Пилот');
});

test('only the seasons with a gap are asked for', () => {
  const seasons = [
    { season_number: 0, episodes: [ep(1, 'Спецвыпуск', '', null, 0)] },
    { season_number: 1, episodes: [ep(1, 'Пилот', 'Описание')] },
    { season_number: 2, episodes: [ep(1, 'Эпизод 1', 'Описание', null, 2)] },
    { season_number: 3 },
  ];
  assert.deepEqual(seasonsLackingText(seasons), [0, 2]);
  assert.deepEqual(seasonsLackingText(russian), [1]);
});

test('the name and the overview come from English each on its own', () => {
  const seasons = [{ season_number: 1, episodes: [
    ep(1, 'Пилот', ''),
    ep(2, 'Эпизод 2', 'Русское описание'),
    ep(3, 'Третья', 'Русское описание'),
  ] }];
  const other = [{ season_number: 1, episodes: [
    ep(1, 'Pilot', 'English overview 1'),
    ep(2, 'Second', 'English overview 2'),
    ep(3, 'Third', 'English overview 3'),
  ] }];
  const [season] = withEnglishText(seasons, other);
  assert.deepEqual(season.episodes.map((e: any) => [e.name, e.overview]), [
    ['Пилот', 'English overview 1'],
    ['Second', 'Русское описание'],
    ['Третья', 'Русское описание'],
  ]);
  assert.equal(seasons[0].episodes[0].overview, '', 'the reply of TMDB is not changed');
  assert.equal(season.episodes[2], seasons[0].episodes[2]);
});

test('without English the episode stays as TMDB gave it', () => {
  const [season] = withEnglishText(russian, english);
  assert.deepEqual(season.episodes.map((e: any) => [e.name, e.overview]), [
    ['Конопля и верования', 'Маомао, Жэньши и Башань по пути в Западную столицу.'],
    ['Problems Accumulate', 'Maomao arrives at the Western Capital.'],
    ['Эпизод 58', ''],
  ]);
  assert.deepEqual(withEnglishText(russian, []), russian);
  assert.deepEqual(withEnglishText(russian, [{ season_number: 2, episodes: [ep(57, 'Other season', 'x', null, 2)] }]), russian);
});

test('the meta waits while the latest aired episode has no text', () => {
  assert.equal(latestAiredLacksText(russian, airedBefore('2026-11-29')), true);
  assert.equal(latestAiredLacksText(russian, airedBefore('2026-11-26')), false, 'episode 56 is translated');
  assert.equal(latestAiredLacksText(russian, airedBefore('2026-01-01')), false, 'nothing aired');
  assert.equal(latestAiredLacksText([], airedBefore('2026-11-29')), false);
});

test('an old gap, a name without an overview and specials', () => {
  const day = airedBefore('2026-11-29');
  const oldGap = [{ season_number: 1, episodes: [ep(1, 'Эпизод 1', '', '2020-01-01'), ep(2, 'Вторая', 'Описание', '2020-01-08')] }];
  assert.equal(latestAiredLacksText(oldGap, day), false);
  const noOverview = [{ season_number: 1, episodes: [ep(1, 'Первая', '', '2026-11-20')] }];
  assert.equal(latestAiredLacksText(noOverview, day), true);
  const special = [
    { season_number: 1, episodes: [ep(1, 'Первая', 'Описание', '2026-11-01')] },
    { season_number: 0, episodes: [ep(1, 'Эпизод 1', '', '2026-11-20', 0)] },
  ];
  assert.equal(latestAiredLacksText(special, day), false);
  const sameDay = [{ season_number: 1, episodes: [ep(1, 'Эпизод 1', '', '2026-11-20'), ep(2, 'Вторая', 'Описание', '2026-11-20')] }];
  assert.equal(latestAiredLacksText(sameDay, day), true, 'aired together, one is not translated');
});
