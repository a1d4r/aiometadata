/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/posterCache/newBytes.test.ts
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Writable } from 'node:stream';

// The poster cache imports './x.js' as the build emits it; ts-node outside the project finds only './x.ts'.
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
const MB = 1024 * 1024;
const HOUR = 3_600_000;
const { withinNewBytes, NewBytesSpent } = require('./newBytes') as typeof import('./newBytes');
const upstream = require('./upstream');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'new-bytes-'));
const env: Record<string, string> = { ENABLE_BUILTIN_POSTER_CACHE: 'true', POSTER_CACHE_BACKGROUNDS: 'true', POSTER_CACHE_DIR: dir, POSTER_CACHE_MEMORY_SIZE: '0' };
const { posterCacheHandler } = require('./handler') as typeof import('./handler');
const store = require('./store') as typeof import('./store');

// TMDB: a 1 MB picture for any name, or a failure.
const picture = Buffer.alloc(MB, 7);
let fetched = 0;
let fetchImage: () => Promise<any>;
const real = upstream.fetchImage;
before(async () => {
  Object.assign(process.env, env);
  upstream.fetchImage = async () => { fetched++; return fetchImage(); };
  await store.init();
});
after(() => {
  upstream.fetchImage = real;
  for (const name of Object.keys(env)) delete process.env[name];
  delete process.env.POSTER_CACHE_NEW_MB_PER_HOUR;
  fs.rmSync(dir, { recursive: true, force: true });
});

// Every test in an hour of its own, the budget being counted anew an hour later.
let clock = Date.now();
beforeEach(() => {
  clock += 3 * HOUR;
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: clock });
  fetched = 0;
  fetchImage = async () => ({ body: picture, contentType: 'image/jpeg', upstream: {} });
});
const image = (size: number) => async () => ({ body: Buffer.alloc(size), contentType: 'image/jpeg' });

test('an image past the budget comes with the refusal, and the next hour lets it in', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '1';
  await withinNewBytes(image(MB / 2));
  await withinNewBytes(image(MB / 2));
  await assert.rejects(withinNewBytes(image(3)), (e: any) => e instanceof NewBytesSpent && e.image.body.length === 3);
  mock.timers.setTime(clock + HOUR - 1);
  await assert.rejects(withinNewBytes(image(1)), NewBytesSpent);
  mock.timers.setTime(clock + HOUR);
  await withinNewBytes(image(1));
});

test('a picture TMDB says is unchanged costs nothing, and neither does a failure', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '1';
  await withinNewBytes(async () => ({ notModified: true, upstream: {} }) as any);
  await assert.rejects(withinNewBytes(async () => { throw new Error('502'); }), /502/);
  await withinNewBytes(image(MB));
  await assert.rejects(withinNewBytes(image(1)), NewBytesSpent);
});

test('0: no budget', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '0';
  for (let i = 0; i < 3; i++) await withinNewBytes(image(MB));
});

async function get(name: string, method = 'GET') {
  const url = `/poster-cache/background/https://image.tmdb.org/t/p/original/${name}.jpg`;
  const chunks: Buffer[] = [];
  const head: Record<string, any> = {};
  const res: any = new Writable({ write(chunk, _e, done) { chunks.push(chunk); done(); } });
  res.setHeader = (k: string, v: any) => { head[k.toLowerCase()] = v; };
  res.status = (code: number) => { res.code = code; return res; };
  res.json = () => res.end();
  const done = new Promise<void>((resolve) => res.on('finish', resolve));
  await posterCacheHandler()({ method, originalUrl: url, headers: {} } as any, res, () => assert.fail('next'));
  await done;
  return { status: res.code, cache: head['x-cache-status'], length: head['content-length'], control: head['cache-control'], size: Buffer.concat(chunks).length };
}

test('over the budget: a new image goes out whole but is not stored, a stored one is still a hit', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '1';
  const stored = await get('first0000000');
  assert.deepEqual([stored.status, stored.cache, stored.size], [200, 'MISS', MB]);
  // The same answer as to a stored one, its length included.
  assert.deepEqual(await get('second000000'), stored);
  assert.deepEqual(await get('second000000'), stored);
  assert.equal(fetched, 3);
  assert.equal((await get('second000000', 'HEAD')).size, 0);
  assert.equal((await get('first0000000')).cache, 'HIT');
  mock.timers.setTime(clock + HOUR);
  await get('second000000');
  assert.equal((await get('second000000')).cache, 'HIT');
});

test('a burst does not go past the budget: all of it is sent, the budget of it stored', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '3';
  fetchImage = async () => { await new Promise((r) => setTimeout(r, 20)); return { body: picture, contentType: 'image/jpeg', upstream: {} }; };
  const names = Array.from({ length: 20 }, (_, i) => `burst${String(i).padStart(7, '0')}`);
  const sent = await Promise.all(names.map((name) => get(name)));
  assert.ok(sent.every((r) => r.status === 200 && r.size === MB));
  const kept = names.filter((name) => store.isCachedFresh('background', `https://image.tmdb.org/t/p/original/${name}.jpg`));
  assert.equal(kept.length, 3);
});

test('over the budget: a host that breaks off is a 502, not a part of the image', async () => {
  process.env.POSTER_CACHE_NEW_MB_PER_HOUR = '1';
  await get('third0000000');
  fetchImage = async () => { throw new Error('aborted'); };
  const broken = await get('fourth000000');
  assert.deepEqual([broken.status, broken.size], [502, 0]);
});
