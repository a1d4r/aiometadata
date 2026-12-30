/*
 * Run (addon/lib/buildInfo.js first: node scripts/generate-build-info.js):
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/posterCache/personWall.test.ts
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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
const { composeWall, personWallHandler, WALL_MIN, WALL_MAX } = require('./personWall') as typeof import('./personWall');
const upstream = require('./upstream');
const sharp = require('sharp');

const TMDB = 'https://image.tmdb.org/t/p/';
const PHOTO = 'faceFaceFaceFace.jpg';
const POSTERS = Array.from({ length: WALL_MAX }, (_, i) => `posterPoster${String.fromCharCode(65 + i)}.jpg`);
const plain = (background: string, width = 342, height = 513): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();

const images: Record<string, any> = {};
const fetched: string[] = [];
upstream.fetchImage = async (url: string) => {
  fetched.push(url);
  const got = images[url];
  if (Buffer.isBuffer(got)) return { body: got, contentType: 'image/jpeg' };
  throw new upstream.UpstreamRejected('In the test table', got ?? 404);
};

async function pixels(jpeg: Buffer) {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  return {
    info,
    at: (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)] as number[],
    most: (left: number, top: number, right: number, bottom: number) => {
      let most = 0;
      for (let y = top; y < bottom; y++) for (let i = (y * info.width + left) * 3; i < (y * info.width + right) * 3; i++) most = Math.max(most, data[i]);
      return most;
    },
  };
}

describe('composeWall', () => {
  test('both sizes hold one picture, black around it', async () => {
    const white = await plain('#ffffff');
    const { full, side } = await composeWall(null, Array(WALL_MIN).fill(white));
    const [a, b] = await Promise.all([full, side].map(pixels));
    assert.deepEqual([a.info.width, a.info.height, b.info.width, b.info.height], [1920, 1080, 1280, 720]);
    assert.ok(a.most(0, 0, 632, 1080) <= 2 && a.most(0, 728, 1920, 1080) <= 2);
    for (const [x, y] of [[1200, 60], [900, 200], [700, 400]]) a.at(x + 640, y).forEach((v, c) => assert.ok(Math.abs(v - b.at(x, y)[c]) <= 2));
    assert.ok(b.most(1000, 0, 1280, 200) > 90, 'the wall is seen at the right');
    const meta = await sharp(full).metadata();
    assert.deepEqual([meta.format, meta.isProgressive, meta.chromaSubsampling], ['jpeg', false, '4:4:4']);
  });

  test('white posters or a white photo leave the text readable', async () => {
    // rgb(175, 175, 160) of the panel's text to a grey of 23: 8 to 1. The text ends at x 920 of the screen.
    const white = await plain('#ffffff');
    for (const n of [WALL_MAX, 3, 0]) assert.ok((await pixels((await composeWall(white, Array(n).fill(white))).side)).most(0, 160, 280, 560) <= 23, `${n} posters`);
  });

  test('one, two or three posters stand at the right, the first the largest', async () => {
    const red = await plain('#ff0000');
    const face = await plain('#4060a0');
    for (const [n, left] of [[1, 880], [2, 608], [3, 380]]) {
      const p = await pixels((await composeWall(face, Array(n).fill(red))).side);
      const isRed = (x: number) => p.at(x, 309)[0] > 100 && p.at(x, 309)[1] < 60;
      assert.ok(isRed(left + 8) && !isRed(left - 8), `${n}: starts at ${left}`);
      assert.ok(isRed(1172) && !isRed(1188), `${n}: ends at 1180`);
    }
  });

  test('the colours are of one brightness whatever the photo', async () => {
    const light = async (colour: string) => (await pixels((await composeWall(await plain(colour), [])).side)).at(1200, 60);
    const [dark, bright] = [await light('#202830'), await light('#d0d8e0')];
    dark.forEach((v, c) => assert.ok(Math.abs(v - bright[c]) < 25, `${dark} ${bright}`));
    assert.ok(dark[2] > dark[0], 'blue stays blue');
  });

  test('refuses a cut-off source', async () => {
    const noise = Buffer.from(Array.from({ length: 342 * 513 * 3 }, (_, i) => (i * 2654435761) >>> 24));
    const whole: Buffer = await sharp(noise, { raw: { width: 342, height: 513, channels: 3 } }).jpeg().toBuffer();
    const cut = whole.subarray(0, Math.floor(whole.length * 0.6));
    const good = await plain('#ffffff');
    await assert.rejects(composeWall(null, [...Array(11).fill(good), cut]));
    await assert.rejects(composeWall(cut, []));
    await assert.rejects(composeWall(null, [good]), /No photo/);
  });
});

describe('personWallHandler', () => {
  const realCwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wall-test-'));
  const saved = process.env.ENABLE_BUILTIN_POSTER_CACHE;
  before(async () => {
    process.chdir(dir);
    process.env.ENABLE_BUILTIN_POSTER_CACHE = 'true';
    process.env.POSTER_CACHE_DIR = path.join(dir, 'cache');
    images[`${TMDB}h632/${PHOTO}`] = await plain('#4060a0', 421, 632);
  });
  after(() => {
    process.chdir(realCwd);
    if (saved === undefined) delete process.env.ENABLE_BUILTIN_POSTER_CACHE;
    else process.env.ENABLE_BUILTIN_POSTER_CACHE = saved;
    delete process.env.POSTER_CACHE_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    fetched.length = 0;
    for (const file of POSTERS) images[`${TMDB}w342/${file}`] = await plain('#ff0000');
  });

  async function ask(method: string, url: string, body?: any) {
    const headers: Record<string, string> = {};
    let sent: any;
    const res: any = {
      headersSent: false,
      statusCode: 200,
      setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; },
      status(code: number) { this.statusCode = code; return this; },
      json(value: any) { sent = value; return this; },
      end(value: any) { sent = value; return this; },
    };
    let passed = false;
    await personWallHandler()({ path: url, method, headers: {}, body }, res, () => { passed = true; });
    return { status: passed ? 'next' : res.statusCode, headers, sent };
  }
  const post = (id: number, posters: any, photo: any = PHOTO) => ask('POST', `/person/v1/${id}`, { photo, posters });

  test('GET never builds; POST builds once, then both pictures are served', async () => {
    const missing = await ask('GET', '/person/v1/full/1.jpg');
    assert.deepEqual([missing.status, missing.headers['cache-control'], fetched.length], [404, 'no-store', 0]);
    assert.deepEqual((await post(1, POSTERS)).sent, { built: true });
    assert.deepEqual(fetched, POSTERS.map((file) => `${TMDB}w342/${file}`), 'no photo for a wall');
    fetched.length = 0;
    assert.deepEqual((await post(1, POSTERS)).sent, { built: false });
    assert.deepEqual(fetched, []);
    for (const size of ['full', 'side']) {
      const r = await ask('GET', `/person/v1/${size}/1.jpg`);
      assert.deepEqual([r.status, r.headers['content-type']], [200, 'image/jpeg']);
      assert.ok(r.sent.length > 10000);
      assert.equal((await ask('HEAD', `/person/v1/${size}/1.jpg`)).status, 200);
    }
  });

  test('a poster gone from TMDB is left out; a failure stores nothing', async () => {
    delete images[`${TMDB}w342/${POSTERS[0]}`];
    assert.equal((await post(2, POSTERS.slice(0, 3))).status, 200);
    images[`${TMDB}w342/${POSTERS[1]}`] = 502;
    const r = await post(3, POSTERS);
    assert.deepEqual([r.status, r.headers['cache-control']], [503, 'no-store']);
    assert.equal((await ask('GET', '/person/v1/side/3.jpg')).status, 404);
    assert.equal((await post(4, [], 'noSuchFaceNoSuch.jpg')).status, 503);
  });

  test('takes file names of TMDB only, and its own paths only', async () => {
    for (const [posters, photo] of [[['../x.jpg'], PHOTO], [['https://a/b.jpg'], PHOTO], ['x', PHOTO], [[5], PHOTO], [[...POSTERS, POSTERS[0]], PHOTO], [[], undefined], [[], '/x.jpg']] as any) {
      assert.equal((await ask('POST', '/person/v1/9', { posters, photo })).status, 400, JSON.stringify([posters, photo]));
    }
    assert.equal((await ask('POST', '/person/v1/9')).status, 400);
    for (const [method, url] of [['POST', '/person/v1/0'], ['POST', '/person/v1/full/1.jpg'], ['GET', '/person/v1/1'], ['GET', '/person/v2/full/1.jpg'], ['PUT', '/person/v1/1'], ['GET', '/person/v1/full/01.jpg']]) {
      assert.equal((await ask(method, url, { photo: PHOTO, posters: [] })).status, 404, `${method} ${url}`);
    }
    assert.equal((await ask('GET', '/card/v1/x.jpg')).status, 'next');
    assert.deepEqual(fetched, []);
  });
});
