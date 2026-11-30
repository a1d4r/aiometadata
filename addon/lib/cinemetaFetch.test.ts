/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/cinemetaFetch.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCinemeta } from './cinemetaFetch';

const failure = (status?: number) => Object.assign(new Error(`status ${status}`), status ? { response: { status } } : {});
const LIVE = 'https://cinemeta-live.strem.io/meta/series/tt1.json?d=20261130';
const V3 = 'https://v3-cinemeta.strem.io/meta/series/tt1.json';
const now = new Date('2026-11-30T23:59:59Z');

async function run(type: string, answers: any[]) {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  let result: any;
  let error: any;
  try { result = await fetchCinemeta(type, 'tt1', get, now); } catch (e) { error = e; }
  return { asked, result, error };
}

test('a series goes to cinemeta-live with the UTC day, and only there when it answers', async () => {
  const { asked, result } = await run('series', [{ data: { meta: { id: 'tt1' } } }]);
  assert.deepEqual(asked, [LIVE]);
  assert.deepEqual(result, { data: { meta: { id: 'tt1' } } });
});

test('a 404 is Cinemeta not knowing the title: no second request', async () => {
  const { asked, error } = await run('series', [failure(404)]);
  assert.deepEqual(asked, [LIVE]);
  assert.equal(error.response.status, 404);
});

test('any other failure falls back to v3 through the edge cache', async () => {
  for (const f of [failure(429), failure(403), failure(503), failure(307), failure()]) {
    const { asked, result } = await run('series', [f, { data: { meta: { id: 'v3' } } }]);
    assert.deepEqual(asked, [LIVE, V3]);
    assert.equal(result.data.meta.id, 'v3');
  }
  const { asked, error } = await run('series', [failure(503), failure(503)]);
  assert.deepEqual(asked, [LIVE, V3]);
  assert.equal(error.response.status, 503);
});

test('a movie stays on v3 only', async () => {
  const { asked } = await run('movie', [{ data: {} }]);
  assert.deepEqual(asked, ['https://v3-cinemeta.strem.io/meta/movie/tt1.json']);
  const failed = await run('movie', [failure(503)]);
  assert.equal(failed.asked.length, 1);
});
