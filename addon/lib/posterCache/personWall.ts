/**
 * The picture at the top of Melange's search screen with the focus on a person: the wall of posters of their works.
 *
 *   GET /poster-cache/person/v1/full/<tmdb>.jpg    1920x1080: the picture at (640, 0, 1280x720) of a black screen
 *   GET /poster-cache/person/v1/side/<tmdb>.jpg    the 1280x720 alone
 *   POST /poster-cache/person/v1/<tmdb>            {photo, posters}, file names of TMDB: builds both
 *
 * From WALL_MIN posters: the first WALL_MAX of them as a dimmed wall at an angle under the mask of the info panel. Fewer:
 * the first three large, on the colours of the photo; none: the colours alone. The drawing is the owner's choice of
 * 30.12.2026 (dune-plugins, experiments/search_people_mock/src/top_mock.py, art_i and art_e).
 *
 * GET never builds: 404 for a person not built. Only the suggest service builds (server/suggest/suggest.py of the server
 * repository): it has the list of works, builds one at a time and keeps the budget of an hour. Caddy lets no POST in.
 * As with a card (card.ts), the shell keeps a picture by its URL for good: a new drawing is a v2 of the path, and a
 * failure is never answered with a picture.
 */
import consola from 'consola';
import { isBuiltinPosterCacheEnabled, isClassEnabled } from './config.js';
import { CARD_V1_MASK } from './cardMask.js';
import {
  FANART_H as H, FANART_W as W, FANART_X, FILE, JPEG, SCREEN_H, SCREEN_W, SOURCE_FAIL_ON, TMDB,
  bodyOf, fail, failureStatus, rawOf, sendPicture, source,
} from './card.js';
import { inImageSlot } from './resize.js';
import * as store from './store.js';
import { fetchImage, isNotModified } from './upstream.js';

const logger = consola.withTag('PersonWall');

// Kept with @person_wall of server/Caddyfile in the server repository.
const PICTURE_PATH = /^\/person\/v1\/(full|side)\/([1-9][0-9]{0,9})\.jpg$/;
const BUILD_PATH = /^\/person\/v1\/([1-9][0-9]{0,9})$/;
const IMAGE_FILE = new RegExp(`^${FILE}\\.(?:jpg|png)$`);

export const WALL_MIN = 12;
/** Kept with WALL_POSTERS of the suggest service: a longer list is a 400. */
export const WALL_MAX = 16;

type Size = 'full' | 'side';
export const wallKey = (size: Size, id: string): string => `person:v1:${size}:${id}`;

// ---- The wall: a grid of tiles turned by 8 degrees, the odd columns lower by a third of a tile.
const TILE_W = 236;
const TILE_H = 354;
const STEP_X = TILE_W + 16;
const STEP_Y = TILE_H + 16;
const COLUMNS = 7;
const ROWS = 4;
const ANGLE = (8 * Math.PI) / 180;
const UP = 40;
const WALL_LIGHT = 0.58;
/** The places (row, column) the mask leaves any light of, the best seen first: the main works go there. */
const PLACES = [[1, 4], [1, 5], [1, 3], [2, 4], [2, 5], [0, 3], [1, 2], [2, 3], [2, 2], [0, 5], [1, 6], [1, 1], [0, 2], [0, 1], [2, 1], [2, 6]];

// ---- Three posters: [width, height, light], centred on one line.
const THREE = [[300, 450, 1], [248, 372, 0.82], [204, 306, 0.64]];
const THREE_RIGHT = 1820 - FANART_X;
const THREE_GAP = 24;
const THREE_Y = 309;

// ---- The colours of the photo, worked out on a grid of 8 px.
const GRID = 8;
const GW = W / GRID;
const GH = H / GRID;
const GLOW_LIGHT = 78; // the mean brightness, whatever the photo
const GLOW_COLOUR = 1.35;

const black = (width: number, height: number) => ({ create: { width, height, channels: 3, background: '#000000' } });
const smooth = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};
const luma = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;

function tile(poster: Buffer, width: number, height: number, light = 1): any {
  return require('sharp')(poster, { failOn: SOURCE_FAIL_ON }).resize(width, height, { fit: 'cover', kernel: 'lanczos3' }).removeAlpha()
    .toColourspace('srgb').linear(light, 0);
}

async function drawWall(posters: Buffer[]): Promise<Buffer> {
  const sharp = require('sharp');
  const layers = await Promise.all(PLACES.map(async ([row, column], i) => {
    const { data, info } = await tile(posters[i % posters.length], TILE_W, TILE_H).raw().toBuffer({ resolveWithObject: true });
    return { input: data, raw: rawOf(info), left: column * STEP_X, top: row * STEP_Y + (column % 2) * Math.floor(TILE_H / 3) };
  }));
  const flat = await sharp(black(COLUMNS * STEP_X, ROWS * STEP_Y)).composite(layers).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [cos, sin] = [Math.cos(ANGLE), Math.sin(ANGLE)];
  const turned = await sharp(flat.data, { raw: rawOf(flat.info) }).affine([[cos, sin], [-sin, cos]], { interpolator: 'bicubic', background: '#000000' })
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = turned.info;
  const lit = await sharp(turned.data, { raw: rawOf(turned.info) })
    .extract({ left: Math.floor((width - W) / 2), top: Math.floor((height - H) / 2) - UP, width: W, height: H })
    .linear(WALL_LIGHT, 0).raw().toBuffer({ resolveWithObject: true });
  return sharp(lit.data, { raw: rawOf(lit.info) }).composite([{ input: CARD_V1_MASK }]).removeAlpha().raw().toBuffer();
}

/** The colours of a photo with nothing of it to make out, on black: gone at the left under the text and at the bottom over the row. */
async function drawGlow(photo: Buffer): Promise<Buffer> {
  const sharp = require('sharp');
  const { width, height } = await sharp(photo, { failOn: SOURCE_FAIL_ON }).metadata();
  if (!width || !height) throw new Error('Photo has no size');
  // The upper two thirds, the face and the background, as 4 x 3 dots.
  const small = await sharp(photo, { failOn: SOURCE_FAIL_ON }).extract({ left: 0, top: 0, width, height: Math.max(1, Math.floor((height * 2) / 3)) })
    .toColourspace('srgb').removeAlpha().resize(240, 240, { fit: 'fill' }).raw().toBuffer();
  const dots = Buffer.alloc(4 * 3 * 3);
  for (let dot = 0; dot < 12; dot++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let y = 0; y < 80; y++) for (let x = 0; x < 60; x++) sum += small[(((dot >> 2) * 80 + y) * 240 + (dot % 4) * 60 + x) * 3 + c];
      dots[dot * 3 + c] = Math.round(sum / 4800);
    }
  }
  const wide = await sharp(dots, { raw: { width: 4, height: 3, channels: 3 } }).resize(GW, GH, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
  const soft = await sharp(wide, { raw: { width: GW, height: GH, channels: 3 } }).blur(12).raw().toBuffer();

  const grid = new Float32Array(GW * GH * 3);
  let light = 0;
  for (let i = 0; i < GW * GH; i++) {
    const grey = luma(soft[i * 3], soft[i * 3 + 1], soft[i * 3 + 2]);
    for (let c = 0; c < 3; c++) grid[i * 3 + c] = Math.min(255, Math.max(0, grey + GLOW_COLOUR * (soft[i * 3 + c] - grey)));
    light += luma(grid[i * 3], grid[i * 3 + 1], grid[i * 3 + 2]) / (GW * GH);
  }
  const shade = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const i = y * GW + x;
      shade[i] = smooth((x * GRID - 160) / 620) * (1 - smooth((y * GRID - 260 - (W - x * GRID) * 0.06) / 400));
      for (let c = 0; c < 3; c++) grid[i * 3 + c] = (Math.min(255, (grid[i * 3 + c] * GLOW_LIGHT) / Math.max(8, light))) * shade[i];
    }
  }
  // To the full size between the dots of the grid, with a grain of +-2 against the bands of a TV; the same every time.
  const out = Buffer.alloc(W * H * 3);
  let seed = 1;
  for (let y = 0; y < H; y++) {
    const gy = Math.min(GH - 1.001, Math.max(0, (y + 0.5) / GRID - 0.5));
    const y0 = Math.floor(gy);
    const fy = gy - y0;
    for (let x = 0; x < W; x++) {
      const gx = Math.min(GW - 1.001, Math.max(0, (x + 0.5) / GRID - 0.5));
      const x0 = Math.floor(gx);
      const fx = gx - x0;
      const a = (1 - fx) * (1 - fy);
      const b = fx * (1 - fy);
      const c = (1 - fx) * fy;
      const d = fx * fy;
      const i = y0 * GW + x0;
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      const grain = (((seed >>> 16) % 5) - 2) * shade[i];
      const at = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        const value = a * grid[i * 3 + k] + b * grid[(i + 1) * 3 + k] + c * grid[(i + GW) * 3 + k] + d * grid[(i + GW + 1) * 3 + k];
        out[at + k] = Math.min(255, Math.max(0, Math.round(value + grain)));
      }
    }
  }
  return out;
}

async function drawThree(photo: Buffer, posters: Buffer[]): Promise<Buffer> {
  const sharp = require('sharp');
  const glow = await drawGlow(photo);
  const sizes = THREE.slice(0, posters.length);
  let x = THREE_RIGHT - sizes.reduce((sum, [width]) => sum + width, 0) - THREE_GAP * (sizes.length - 1);
  const layers: any[] = [];
  for (const [i, [width, height, light]] of sizes.entries()) {
    const y = THREE_Y - height / 2;
    const box = (rest: string, w = width, h = height) => `<rect width="${w}" height="${h}" rx="8" ${rest}/>`;
    const shadow = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${box(`x="${x}" y="${y + 8}" fill-opacity="${190 / 255}"`)}</svg>`))
      .blur(22).png().toBuffer();
    const rounded = await sharp(await tile(posters[i], width, height, light).png().toBuffer())
      .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${box('')}</svg>`), blend: 'dest-in' }]).png().toBuffer();
    layers.push({ input: shadow, left: 0, top: 0 }, { input: rounded, left: x, top: y });
    x += width + THREE_GAP;
  }
  return sharp(glow, { raw: { width: W, height: H, channels: 3 } }).composite(layers).removeAlpha().raw().toBuffer();
}

/** Both sizes of the picture. photo is needed for fewer than WALL_MIN posters. */
export async function composeWall(photo: Buffer | null, posters: Buffer[]): Promise<Record<Size, Buffer>> {
  const sharp = require('sharp');
  if (posters.length < WALL_MIN && !photo) throw new Error('No photo');
  const art = { input: posters.length >= WALL_MIN ? await drawWall(posters) : await drawThree(photo!, posters), raw: { width: W, height: H, channels: 3 } };
  const [full, side] = await Promise.all([
    sharp(black(SCREEN_W, SCREEN_H)).composite([{ ...art, left: FANART_X, top: 0 }]).jpeg(JPEG).toBuffer(),
    sharp(art.input, { raw: art.raw }).jpeg(JPEG).toBuffer(),
  ]);
  return { full, side };
}

/** A poster of TMDB, null if it is gone there. Not through the cache: tiles show another size, this copy is used once. */
async function fetchPoster(file: string): Promise<Buffer | null> {
  try {
    const got = await fetchImage(`${TMDB}w342/${file}`);
    if (isNotModified(got)) throw new Error(`Not modified without validators: ${file}`);
    return got.body;
  } catch (error) {
    if (failureStatus(error) === 404) return null;
    throw error;
  }
}

async function isBuilt(id: string): Promise<boolean> {
  return !!(await store.get('processed', wallKey('full', id))) && !!(await store.get('processed', wallKey('side', id)));
}

async function build(id: string, photo: string, files: string[]): Promise<void> {
  const settled = await Promise.allSettled(files.map(fetchPoster));
  const failed = settled.find((r) => r.status === 'rejected');
  if (failed) throw (failed as PromiseRejectedResult).reason;
  const posters = settled.map((r) => (r as PromiseFulfilledResult<Buffer | null>).value).filter((body): body is Buffer => !!body);
  const face = posters.length < WALL_MIN ? await source('poster', `${TMDB}h632/${photo}`) : null;
  const made = await inImageSlot(() => composeWall(face, posters), posters.reduce((sum, p) => sum + p.length, 0));
  for (const size of ['side', 'full'] as const) await store.put('processed', wallKey(size, id), made[size], 'image/jpeg');
  // put() does not say that the disk refused.
  if (!(await isBuilt(id))) throw new Error('Not stored');
}

export function personWallHandler() {
  return async function handle(req: any, res: any, next: any): Promise<void> {
    if (!req.path.startsWith('/person/') || !isBuiltinPosterCacheEnabled()) return next();
    if (req.method === 'GET' || req.method === 'HEAD') {
      const m = PICTURE_PATH.exec(req.path);
      // An expired one is the same picture: its path names it for good.
      const entry = m && (await store.get('processed', wallKey(m[1] as Size, m[2])));
      if (!entry) return fail(res, 404, 'No such picture');
      return sendPicture(req, res, await bodyOf(entry), entry.etag, 'HIT');
    }
    const id = req.method === 'POST' && BUILD_PATH.exec(req.path)?.[1];
    if (!id) return fail(res, 404, 'Expected POST /poster-cache/person/v1/<tmdb>');
    const { photo, posters } = req.body || {};
    if (!IMAGE_FILE.test(photo) || !Array.isArray(posters) || posters.length > WALL_MAX || !posters.every((file) => IMAGE_FILE.test(file))) {
      return fail(res, 400, 'Expected {photo, posters} of TMDB file names');
    }
    if (!isClassEnabled('processed')) return fail(res, 503, 'Nowhere to keep the picture');
    try {
      const built = !(await isBuilt(id));
      if (built) await build(id, photo, posters);
      res.status(200).json({ built });
    } catch (error: any) {
      logger.warn(`${id}: ${error?.message || error}`);
      fail(res, 503, 'Not built');
    }
  };
}
