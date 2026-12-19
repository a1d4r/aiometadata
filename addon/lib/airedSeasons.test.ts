/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/airedSeasons.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airedSeasonCount, lacksSeasonCount } from './airedSeasons';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const s = (season_number: number, air_date: string | null, episode_count = 10) => ({ season_number, air_date, episode_count });

test('regular seasons out: season 0 and announced seasons are not counted', () => {
  // The Dark Winds of TMDB on 19.12.2026: S5 announced (number_of_seasons 5).
  assert.equal(airedSeasonCount({ seasons: [s(0, '2022-05-01'), s(1, '2022-06-12'), s(2, '2023-07-30'), s(3, '2025-03-09'), s(4, '2026-02-15'), s(5, '2027-03-01')], last_episode_to_air: { season_number: 4 } }, NOW), 4);
});

test('undated seasons up to the last episode out count (One Piece S22-S23)', () => {
  const seasons = [s(0, '1999-12-15'), s(1, '1999-10-20'), s(2, null), s(21, '2019-07-08'), s(22, null), s(23, null)];
  assert.equal(airedSeasonCount({ seasons, last_episode_to_air: { season_number: 23 } }, NOW), 5);
  assert.equal(airedSeasonCount({ seasons, last_episode_to_air: null }, NOW), 3); // S2 before S21
});

test('an undated season before a season out counts, though TMDB has the last episode out earlier (Outcast)', () => {
  const seasons = [s(1, '2023-03-26', 4), s(4, '2025-10-31', 4), s(5, null, 4), s(6, '2026-11-30', 4), s(7, null, 4), s(8, null, 4), s(9, '2026-12-07', 4), s(10, '2026-12-13', 4), s(11, null, 4)];
  assert.equal(airedSeasonCount({ seasons, last_episode_to_air: { season_number: 6 } }, NOW), 8);
});

test('a season out today counts, one out tomorrow does not; a season without episodes does not', () => {
  assert.equal(airedSeasonCount({ seasons: [s(1, '2026-12-19'), s(2, '2026-12-20'), s(3, '2020-01-01', 0)] }, NOW), 1);
});

test('no seasons: 0, whatever the answer', () => {
  assert.equal(airedSeasonCount({}, NOW), 0);
  assert.equal(airedSeasonCount(null, NOW), 0);
  assert.equal(airedSeasonCount({ seasons: 'x' }, NOW), 0);
});

test('only a TMDB series without the number is rebuilt', () => {
  assert.equal(lacksSeasonCount({ type: 'series', _metaProvider: 'tmdb', app_extras: {} }), true);
  assert.equal(lacksSeasonCount({ type: 'series', _metaProvider: 'tmdb' }), true);
  assert.equal(lacksSeasonCount({ type: 'series', _metaProvider: 'tmdb', app_extras: { seasons: 0 } }), false);
  assert.equal(lacksSeasonCount({ type: 'series', _metaProvider: 'tvdb', app_extras: {} }), false);
  assert.equal(lacksSeasonCount({ type: 'movie', _metaProvider: 'tmdb', app_extras: {} }), false);
});

test('the next season: the earliest to come by its date, or the next episode when it opens a season', async () => {
  const { nextSeasonAt } = require('./airedSeasons');
  assert.equal(nextSeasonAt({ seasons: [s(0, '2027-01-01'), s(1, '2020-01-01'), s(2, '2027-03-01'), s(3, '2027-02-01')] }, NOW), '2027-02-01T00:00:00.000Z');
  assert.equal(nextSeasonAt({ seasons: [s(1, '2020-01-01'), s(2, null)], next_episode_to_air: { season_number: 2, episode_number: 1, air_date: '2027-01-10' } }, NOW), '2027-01-10T00:00:00.000Z');
  assert.equal(nextSeasonAt({ seasons: [s(1, '2026-12-01')], next_episode_to_air: { season_number: 1, episode_number: 4, air_date: '2026-12-22' } }, NOW), null);
  assert.equal(nextSeasonAt({}, NOW), null);
});

test('a meta without videos lapses when its next season starts', () => {
  const settings = require.resolve('./settingsService');
  require.cache[settings] = { id: settings, filename: settings, loaded: true, exports: { getSetting: () => '' } } as any;
  const { clampMetaTtlToAirWindow } = require('./metaAirWindow');
  const week = 7 * 86400;
  const ttl = clampMetaTtlToAirWindow({ type: 'series', __nextSeasonAt: '2026-12-21T00:00:00.000Z' }, week, NOW);
  assert.ok(ttl < 3 * 86400, `held ${ttl}s`);
  assert.equal(clampMetaTtlToAirWindow({ type: 'series', __nextSeasonAt: '2026-12-01T00:00:00.000Z' }, week, NOW), week);
  assert.equal(clampMetaTtlToAirWindow({ type: 'series' }, week, NOW), week);
});
