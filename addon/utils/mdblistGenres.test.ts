/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test --test-force-exit addon/utils/mdblistGenres.test.ts
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

{
  const Module = require('node:module');
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request: string, ...rest: any[]) {
    try {
      return resolve.call(this, request, ...rest);
    } catch (error) {
      if (request.startsWith('.') && request.endsWith('.js')) return resolve.call(this, request.slice(0, -3), ...rest);
      throw error;
    }
  };
}
function stub(name: string, exports: any) {
  const id = require.resolve(path.join(__dirname, name));
  require.cache[id] = { id, filename: id, loaded: true, exports } as any;
}
// The cache keeps nothing here, as cacheWrapGlobal does with a failure.
stub('../lib/getCache', { cacheWrapMDBListGenres: (_key: string, method: () => Promise<any>) => method(), cacheWrapGlobal: (_k: string, m: () => any) => m(), cacheWrapMetaSmart: () => null });
stub('../lib/getMeta', { getMeta: async () => null });
stub('../lib/id-resolver', { resolveAllIds: async () => ({}) });
stub('../lib/settingsService', { getSetting: () => undefined });
const { fetchMDBListGenres } = require('./mdbList');

let asked: string[] = [];
let answer: () => Response;
globalThis.fetch = (async (url: any) => { asked.push(String(url)); return answer(); }) as any;
beforeEach(() => { asked = []; });

test('a dead key is asked once in ten minutes, not on every manifest', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  answer = () => new Response('{}', { status: 401 });
  for (let i = 0; i < 3; i++) assert.deepEqual(await fetchMDBListGenres('dead', false), []);
  assert.equal(asked.length, 1);
  // The other list and another key are their own.
  await fetchMDBListGenres('dead', true);
  assert.equal(asked.length, 2);
  answer = () => new Response(JSON.stringify([{ title: 'Action', slug: 'action' }]));
  assert.deepEqual(await fetchMDBListGenres('alive', false), ['Action']);
  t.mock.timers.setTime(1_800_000_000_000 + 10 * 60 * 1000);
  assert.deepEqual(await fetchMDBListGenres('dead', false), ['Action']);
});
