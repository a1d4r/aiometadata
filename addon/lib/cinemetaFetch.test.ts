/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/cinemetaFetch.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCinemeta, fetchCinemetaLive } from './cinemetaFetch';

const failure = (status?: number) => Object.assign(new Error(`status ${status}`), status ? { response: { status } } : {});
const redirect = (status: number) => Object.assign(new Error(`status ${status}`), {
  response: { status, headers: { location: 'https://cinemeta-live.strem.io/meta/series/tt1.json' } },
});
const LIVE = 'https://cinemeta-live.strem.io/meta/series/tt1.json?d=20261130';
const V3 = 'https://v3-cinemeta.strem.io/meta/series/tt1.json';
const now = new Date('2026-11-30T23:59:59Z');

async function run(type: string, answers: any[]) {
  const asked: string[] = [];
  const options: any[] = [];
  const get = async (url: string, opts?: any) => {
    asked.push(url);
    options.push(opts);
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  let result: any;
  let error: any;
  try { result = await fetchCinemeta(type, 'tt1', get, now); } catch (e) { error = e; }
  return { asked, options, result, error };
}

test('a series v3 answers itself is taken from v3, with no request to cinemeta-live', async () => {
  const { asked, options, result } = await run('series', [{ data: { meta: { id: 'tt1', tvdb_id: 431162 } } }]);
  assert.deepEqual(asked, [V3]);
  assert.deepEqual(options, [{ maxRedirects: 0 }]);
  assert.deepEqual(result, { data: { meta: { id: 'tt1', tvdb_id: 431162 } } });
});

test('a series v3 redirects goes to cinemeta-live with the UTC day', async () => {
  for (const status of [301, 302, 307, 308]) {
    const { asked, options, result } = await run('series', [redirect(status), { data: { meta: { id: 'live' } } }]);
    assert.deepEqual(asked, [V3, LIVE]);
    assert.deepEqual(options[0], { maxRedirects: 0 });
    assert.equal(result.data.meta.id, 'live');
  }
});

test('a 404 is Cinemeta not knowing the title: no second request', async () => {
  const { asked, error } = await run('series', [failure(404)]);
  assert.deepEqual(asked, [V3]);
  assert.equal(error.response.status, 404);
});

test('any other v3 failure tries cinemeta-live with the UTC day, once', async () => {
  for (const f of [failure(429), failure(403), failure(503), failure()]) {
    const { asked, result } = await run('series', [f, { data: { meta: { id: 'live' } } }]);
    assert.deepEqual(asked, [V3, LIVE]);
    assert.equal(result.data.meta.id, 'live');
  }
  const { asked, error } = await run('series', [failure(503), failure(503)]);
  assert.deepEqual(asked, [V3, LIVE]);
  assert.equal(error.response.status, 503);
  const gone = await run('series', [redirect(307), failure(404)]);
  assert.deepEqual(gone.asked, [V3, LIVE]);
  assert.equal(gone.error.response.status, 404);
});

test('a movie stays on v3 only, redirects followed', async () => {
  const { asked, options } = await run('movie', [{ data: {} }]);
  assert.deepEqual(asked, ['https://v3-cinemeta.strem.io/meta/movie/tt1.json']);
  assert.deepEqual(options, [undefined]);
  const failed = await run('movie', [failure(503)]);
  assert.equal(failed.asked.length, 1);
});

test('fetchCinemetaLive asks cinemeta-live under the UTC day, the key v3\'s fallback uses', async () => {
  const asked: string[] = [];
  const result = await fetchCinemetaLive('tt1', async (url: string) => { asked.push(url); return { data: { meta: { id: 'live' } } }; }, now);
  assert.deepEqual(asked, [LIVE]);
  assert.equal(result.data.meta.id, 'live');
});
