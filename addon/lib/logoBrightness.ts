/**
 * Whether a TMDB logo shows on the dark screens of Melange (its card, the info panel of a row,
 * the card background of /poster-cache/card/). TMDB keeps logos for a light background too: black
 * letters on transparency, which over black show nothing, and Melange hides the title as text
 * whenever it has a logo.
 *
 * Measured by the share of the opaque pixels that are lit: their brightest channel at LIT_MIN
 * or more. Not by the mean luminance: a saturated red or blue logo is as dim as dark grey by
 * luminance and reads well on black. 2139 logos of the rows of Melange (15.12.2026): 24 under
 * 0.10 (black or dark grey, the title unreadable), the next at 0.15 (a dark blue logo, readable),
 * then 0.17 (half of the title black, half orange), so DARK_BELOW lies in the gap.
 */

// The store keeps the share, not the verdict: DARK_BELOW may move freely. A change to LIT_MIN,
// OPAQUE_MIN or MEASURE_SIZE makes new measures unlike the stored ones: then
// UPDATE tmdb_logos SET lit = NULL in tmdblogos.sqlite, and each logo is measured again.

/** The brightest channel of a pixel that shows on black. */
export const LIT_MIN = 80;
/** A logo with fewer of its opaque pixels lit does not show. */
export const DARK_BELOW = 0.12;
/** Opaque enough to count: half covered. */
const OPAQUE_MIN = 128;
/** Enough to tell, a few KB: the measures of w92 and w185 agreed on every logo of the sample. */
const MEASURE_SIZE = 'w92';

/**
 * The share of the opaque pixels of an image that are lit; 0 for an image with none opaque.
 * Outside the image slots of the poster cache (inImageSlot): a w92 logo is a few KB. Not a way
 * for bigger images.
 */
export async function litShare(image: Buffer): Promise<number> {
  const sharp = require('sharp');
  const { data, info } = await sharp(image, { failOn: 'truncated' })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`Expected RGBA, got ${info.channels} channels`);
  let opaque = 0;
  let lit = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < OPAQUE_MIN) continue;
    opaque++;
    if (Math.max(data[i], data[i + 1], data[i + 2]) >= LIT_MIN) lit++;
  }
  return opaque === 0 ? 0 : lit / opaque;
}

/** Thrown when TMDB gave something that is not an image: measuring it again would give the same. */
export class UnreadableLogo extends Error {}

/**
 * The lit share of a TMDB logo by its file name. Asked as .png, as the card does: TMDB
 * rasterises an SVG, so none is parsed here. Network and TMDB errors are thrown as they are.
 */
export async function measureLogo(file: string): Promise<number> {
  const { fetchImage, isNotModified, OversizeImage } = require('./posterCache/upstream');
  const stem = file.replace(/\.[A-Za-z0-9]+$/, '');
  let body: Buffer;
  try {
    const outcome = await fetchImage(`https://image.tmdb.org/t/p/${MEASURE_SIZE}/${stem}.png`);
    if (isNotModified(outcome)) throw new Error('Not modified without validators');
    body = outcome.body;
  } catch (error) {
    if (error instanceof OversizeImage) {
      (error.stream as any).destroy?.();
      throw new UnreadableLogo(`Logo over the size limit: ${file}`);
    }
    throw error;
  }
  try {
    return await litShare(body);
  } catch (error) {
    throw new UnreadableLogo(`Could not decode ${file}: ${(error as Error).message}`);
  }
}
