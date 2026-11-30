/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/releasedEpisodes.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withReleasedEpisodes } from './releasedEpisodes';

const ep = (season: number, episode: number, released: string | Date | null, extra: any = {}) =>
  ({ id: `tt1:${season}:${episode}`, season, episode, released, ...extra });
const series = (videos: any[], extra: any = {}) => ({ id: 'tt1', type: 'series', videos, ...extra });
const dates = (meta: any) => Object.fromEntries(meta.videos.map((v: any) => [`${v.season}:${v.episode}`, v.released]));
const NOON = Date.parse('2026-11-30T12:00:00Z');

// Изгой (tt27301485) on 30.11.2026: TMDB has S5, S7, S8 undated and S6 weekly from 30.11 17:00Z; Alloha 8 × 4.
function izgoy() {
  const videos: any[] = [];
  for (let s = 1; s <= 8; s++) {
    for (let e = 1; e <= 4; e++) {
      const released = s <= 4 ? new Date(Date.UTC(2022 + Math.ceil(s / 2), s, e * 7)).toISOString()
        : s === 6 ? new Date(Date.UTC(2026, 10, 30 + (e - 1) * 7, 17)).toISOString() : null;
      videos.push(ep(s, e, released, { available: released !== null && Date.parse(released) <= NOON }));
    }
  }
  return series(videos);
}
const IZGOY = { seasons: [1, 2, 3, 4, 5, 6, 7, 8].map((s) => [s, 4]) as [number, number][], released: '2026-11-30T07:37:29Z' };

test('Изгой: every episode Alloha has is out by its row\'s date, the ones TMDB dates later too', () => {
  const meta = izgoy();
  const out = withReleasedEpisodes(meta, IZGOY, NOON);
  for (const v of out.videos) {
    assert.ok(Date.parse(v.released) <= NOON, `${v.season}:${v.episode} ${v.released}`);
    assert.equal(v.available, true);
  }
  assert.equal(dates(out)['7:1'], '2026-11-30T07:37:29.000Z');
  assert.equal(dates(out)['6:2'], '2026-11-30T07:37:29.000Z', 'the earlier of TMDB\'s and Alloha\'s');
  assert.equal(dates(out)['1:1'], meta.videos[0].released, 'a date in the past stays');
  assert.equal(meta.videos[16].released, null, 'the meta itself is not changed');
});

test('between dated episodes: the date of the one before (rule a), without Alloha', () => {
  // Лунтик: TMDB dates only the first and the last episode of a season.
  const videos = [ep(1, 1, '2006-09-01T12:00:00.000Z'), ep(1, 2, null), ep(1, 3, null), ep(1, 4, '2006-12-01T12:00:00.000Z'),
    ep(2, 1, null), ep(2, 2, '2007-03-01T12:00:00.000Z'), ep(2, 3, null), ep(2, 4, null)];
  const out = dates(withReleasedEpisodes(series(videos), null, NOON));
  assert.deepEqual(out, {
    '1:1': '2006-09-01T12:00:00.000Z', '1:2': '2006-09-01T12:00:00.000Z', '1:3': '2006-09-01T12:00:00.000Z',
    '1:4': '2006-12-01T12:00:00.000Z', '2:1': '2006-12-01T12:00:00.000Z', '2:2': '2007-03-01T12:00:00.000Z',
    '2:3': null, '2:4': null,
  }, 'the tail after the last dated episode is left alone');
});

test('rule a: the first undated episodes take the date of the next; whole undated seasons between dated ones too', () => {
  const first = dates(withReleasedEpisodes(series([ep(1, 1, null), ep(1, 2, '2020-01-08T12:00:00.000Z')]), null, NOON));
  assert.equal(first['1:1'], '2020-01-08T12:00:00.000Z');
  // Наш спецназ: S2 and S3 undated, S4 dated from its 35th episode.
  const gap = dates(withReleasedEpisodes(series([ep(1, 1, '2020-01-01T12:00:00.000Z'), ep(1, 2, null),
    ep(2, 1, null), ep(3, 1, null), ep(4, 35, '2026-03-01T12:00:00.000Z')]), null, NOON));
  assert.deepEqual([gap['1:2'], gap['2:1'], gap['3:1']], Array(3).fill('2020-01-01T12:00:00.000Z'));
  // Only a date in the past counts as out.
  const future = dates(withReleasedEpisodes(series([ep(1, 1, '2020-01-01T12:00:00.000Z'), ep(1, 2, null), ep(1, 3, '2027-01-01T12:00:00.000Z')]), null, NOON));
  assert.equal(future['1:2'], null);
});

test('Бомба: TMDB lists 16 episodes, Alloha has 8: the extra ones stay not out', () => {
  const videos = Array.from({ length: 16 }, (_, i) => ep(1, i + 1, i < 8 ? new Date(Date.UTC(2020, 0, 1 + i * 7)).toISOString() : null));
  const out = withReleasedEpisodes(series(videos), { seasons: [[1, 8]], released: '2020-03-01T00:00:00Z' }, NOON);
  assert.deepEqual(out.videos.slice(8).map((v: any) => v.released), Array(8).fill(null));
});

test('rule b: only seasons and numbers Alloha has; a row dated later than now gives nothing', () => {
  const videos = [ep(1, 1, '2026-11-01T12:00:00.000Z'), ep(1, 2, null), ep(2, 1, null)];
  const out = dates(withReleasedEpisodes(series(videos), { seasons: [[1, 2]], released: '2026-11-20T00:00:00Z' }, NOON));
  assert.deepEqual(out, { '1:1': '2026-11-01T12:00:00.000Z', '1:2': '2026-11-20T00:00:00.000Z', '2:1': null });
  const later = dates(withReleasedEpisodes(series(videos), { seasons: [[1, 2]], released: '2026-12-20T00:00:00Z' }, NOON));
  assert.equal(later['1:2'], null);
});

test('specials stay as they are', () => {
  const out = dates(withReleasedEpisodes(series([ep(0, 1, null), ep(1, 1, '2020-01-01T12:00:00.000Z'), ep(0, 2, null),
    ep(1, 2, '2020-01-08T12:00:00.000Z')]), { seasons: [[0, 5]], released: '2020-02-01T00:00:00Z' }, NOON));
  assert.equal(out['0:1'], null);
  assert.equal(out['0:2'], null);
});

test('a Date stays a Date: in the process released may be one', () => {
  const videos = [ep(1, 1, new Date('2020-01-01T12:00:00Z')), ep(1, 2, null), ep(1, 3, new Date('2020-01-15T12:00:00Z'))];
  const out = withReleasedEpisodes(series(videos), null, NOON);
  assert.ok(out.videos[1].released instanceof Date);
  assert.equal(out.videos[1].released.toISOString(), '2020-01-01T12:00:00.000Z');
  assert.equal('available' in out.videos[1], false, 'available only where the builder put it');
});

test('nothing to change: the same meta', () => {
  const meta = series([ep(1, 1, '2020-01-01T12:00:00.000Z')]);
  assert.equal(withReleasedEpisodes(meta, null, NOON), meta);
  const movie = { id: 'tt2', type: 'movie' };
  assert.equal(withReleasedEpisodes(movie, { seasons: [[1, 1]], released: '2020-01-01T00:00:00Z' }, NOON), movie);
  assert.equal(withReleasedEpisodes(null, null, NOON), null);
  const bad = series([null, ep(1, 1, 'not a date'), { season: '1', episode: 2, released: null }, ep(1, 3, '2020-01-01T12:00:00.000Z')]);
  assert.equal(withReleasedEpisodes(bad, null, NOON).videos[1].released, '2020-01-01T12:00:00.000Z', 'an unreadable date is no date');
});
