/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/kpCast.test.ts
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.KP_SERVICE_URL = 'http://kp.test:8080';
const { withRussianCast, latinNames, forgetAll } = require('./kpCast');

let asked: any[] = [];
let answer: (items: any[]) => any = () => ({ data: [] });
(globalThis as any).fetch = async (url: string, init: any) => {
  assert.equal(url, 'http://kp.test:8080/staff');
  const items = JSON.parse(init.body).items;
  asked.push(items);
  const body = answer(items);
  return { ok: true, status: 200, json: async () => body };
};

const school = () => ({
  id: 'tt6915100', kpId: '764773',
  app_extras: { cast: [{ name: 'Sofia Wylie', character: 'Agatha' }, { name: 'Софиа Энн Карузо' }, { name: 'Holly Sturton' }, { name: 'Sofia Wylie' }] },
});

beforeEach(() => { forgetAll(); asked = []; });

test('Latin names only, once each', () => {
  assert.deepEqual(latinNames(school()), ['Sofia Wylie', 'Holly Sturton']);
  assert.deepEqual(latinNames({ app_extras: { cast: [{ name: '송혜교' }, { name: '' }, {}, { name: 5 }] } }), ['송혜교']);
});

test('a Russian name replaces the Latin one on a copy; the tile itself is not changed', async () => {
  answer = (items) => ({ data: items.map(() => ({ names: { 'Sofia Wylie': 'София Уайли' } })) });
  const tile = school();
  const [out] = await withRussianCast([tile]);
  assert.deepEqual(out.app_extras.cast.map((a: any) => a.name), ['София Уайли', 'Софиа Энн Карузо', 'Holly Sturton', 'София Уайли']);
  assert.equal(out.app_extras.cast[0].character, 'Agatha');
  assert.equal(tile.app_extras.cast[0].name, 'Sofia Wylie');
  assert.deepEqual(asked, [[{ kp: 764773, names: ['Sofia Wylie', 'Holly Sturton'] }]]);
  await withRussianCast([school()]);
  assert.equal(asked.length, 1, 'kept in memory, misses too');
});

test('pending: Latin now, not asked again for a while', async () => {
  answer = (items) => ({ data: items.map(() => ({ pending: true })) });
  const tiles = [school()];
  assert.equal((await withRussianCast(tiles)), tiles);
  await withRussianCast([school()]);
  assert.equal(asked.length, 1);
});

test('no kpId, no Latin name or no KP_SERVICE_URL: nothing asked, the same array', async () => {
  const tiles = [{ id: 'tt1', app_extras: { cast: [{ name: 'Sofia Wylie' }] } }, { id: 'tt2', kpId: '5', app_extras: { cast: [{ name: 'Пол' }] } }, null];
  assert.equal(await withRussianCast(tiles), tiles);
  assert.equal(asked.length, 0);
});

test('kp down: Latin names, and kp is left alone for a minute', async () => {
  answer = () => { throw new Error('boom'); };
  const tiles = [school()];
  assert.equal(await withRussianCast(tiles), tiles);
  assert.equal(await withRussianCast(tiles), tiles);
  assert.equal(asked.length, 1);
});

test('a name kp did not give in Cyrillic is not put in', async () => {
  answer = (items) => ({ data: items.map(() => ({ names: { 'Sofia Wylie': 'Sofia Wylie', 'Holly Sturton': 5 } })) });
  const tiles = [school()];
  assert.equal(await withRussianCast(tiles), tiles);
});
