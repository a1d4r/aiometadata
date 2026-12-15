/*
 * Run without network:
 *   TS_NODE_SKIP_PROJECT=1 TS_NODE_TRANSPILE_ONLY=1 \
 *   TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","target":"es2022","esModuleInterop":true,"ignoreDeprecations":"6.0"}' \
 *   node --require ts-node/register --test addon/lib/logoBrightness.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

// TMDB answers from a table: the URL asked and the bytes to give.
const asked: string[] = [];
let answer: Buffer | Error = Buffer.alloc(0);
{
  const Module = require('node:module');
  const file = require.resolve('./posterCache/upstream');
  const mod = new Module(file);
  mod.filename = file;
  mod.loaded = true;
  mod.exports = {
    OversizeImage: class OversizeImage extends Error {},
    isNotModified: (outcome: any) => outcome.notModified === true,
    fetchImage: async (url: string) => {
      asked.push(url);
      if (answer instanceof Error) throw answer;
      return { body: answer, contentType: 'image/png' };
    },
  };
  require.cache[file] = mod;
}

import { DARK_BELOW, UnreadableLogo, litShare, measureLogo } from './logoBrightness';

const sharp = require('sharp');

/** A logo w x h: its left part (share) in one colour, the rest in another, both opaque, on transparency around. */
async function logo(left: number[], right: number[], share: number, opts: { gray?: boolean; palette?: boolean } = {}): Promise<Buffer> {
  const w = 100, h = 20;
  const px = Buffer.alloc((w + 20) * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = x < w * share ? left : right;
      px.set([...c, 255], ((y * (w + 20)) + x) * 4);
    }
  }
  let img = sharp(px, { raw: { width: w + 20, height: h, channels: 4 } });
  if (opts.gray) img = img.toColourspace('b-w');
  return img.png(opts.palette ? { palette: true } : {}).toBuffer();
}

describe('litShare', () => {
  test('black or dark grey letters: none lit', async () => {
    assert.equal(await litShare(await logo([0, 0, 0], [0, 0, 0], 1)), 0);
    assert.equal(await litShare(await logo([36, 36, 36], [36, 36, 36], 1)), 0);
  });

  test('saturated red and blue show, as dim as they are by luminance', async () => {
    assert.equal(await litShare(await logo([200, 0, 0], [20, 40, 160], 0.5)), 1);
  });

  test('half black, half orange', async () => {
    assert.equal(await litShare(await logo([0, 0, 0], [240, 120, 0], 0.5)), 0.5);
  });

  test('gray with alpha and a palette with tRNS are read as RGBA', async () => {
    const gray = await logo([0, 0, 0], [0, 0, 0], 1, { gray: true });
    assert.equal((await sharp(gray).metadata()).channels, 2);
    assert.equal(await litShare(gray), 0);
    assert.equal(await litShare(await logo([255, 255, 255], [0, 0, 0], 0.3, { gray: true })), 0.3);
    const palette = await logo([255, 255, 255], [0, 0, 0], 0.25, { palette: true });
    assert.equal((await sharp(palette).metadata()).isPalette, true);
    assert.equal(await litShare(palette), 0.25);
  });

  test('nothing opaque: none lit', async () => {
    const clear = await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
    assert.equal(await litShare(clear), 0);
  });

  test('the line lies between the dark logos and the readable ones of the sample', () => {
    assert.ok(DARK_BELOW > 0.1 && DARK_BELOW < 0.15);
  });
});

describe('measureLogo', () => {
  test('asks TMDB for a small PNG, an SVG too', async () => {
    asked.length = 0;
    answer = await logo([255, 255, 255], [255, 255, 255], 1);
    assert.equal(await measureLogo('abc.svg'), 1);
    assert.equal(await measureLogo('def.png'), 1);
    assert.deepEqual(asked, ['https://image.tmdb.org/t/p/w92/abc.png', 'https://image.tmdb.org/t/p/w92/def.png']);
  });

  test('not an image: UnreadableLogo; a network error as it is', async () => {
    answer = Buffer.from('<html>');
    await assert.rejects(measureLogo('abc.png'), UnreadableLogo);
    answer = new Error('ETIMEDOUT');
    await assert.rejects(measureLogo('abc.png'), (e: any) => !(e instanceof UnreadableLogo) && e.message === 'ETIMEDOUT');
  });
});
