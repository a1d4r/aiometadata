import consola from 'consola';
import { envInt } from '../../utils/envNumber.js';
import { isNotModified, type FetchedImage, type FetchOutcome } from './upstream.js';

/**
 * New images an hour for every client together, in bytes: POSTER_CACHE_NEW_MB_PER_HOUR. Any art
 * of TMDB passes Caddy, 900 a minute an IP, and each one the cache does not have takes its place
 * in it: one client asking for `original` backdrops would push out what everyone else uses. Over
 * the budget an image goes out all the same but is not stored. Melange brings in 30-120 MB an
 * hour, 376 at most (14-22.12.2026).
 * The sources of the cards (card.ts) are not counted here: POSTER_CARD_BUILDS_PER_HOUR holds them
 * to ~0.5 GB an hour more. 0 means no budget here, and no new cards at all there.
 */
const logger = consola.withTag('PosterCache');
const MB_PER_HOUR = 1024;
const MB = 1024 * 1024;
const HOUR_MS = 3_600_000;

let hourFrom = 0;
let bytes = 0;
let warned = false;

/** The image has no room in the budget of the hour: to be sent, not stored. */
export class NewBytesSpent extends Error {
  constructor(readonly image: FetchedImage) {
    super('New images of the hour are spent');
  }
}

function takeNewBytes(size: number, now = Date.now()): boolean {
  if (now - hourFrom >= HOUR_MS || now < hourFrom) {
    hourFrom = now;
    bytes = 0;
    warned = false;
  }
  const budget = envInt('POSTER_CACHE_NEW_MB_PER_HOUR', MB_PER_HOUR, 0) * MB;
  if (budget && bytes + size > budget) {
    // Once an hour: an attack, or a budget too small for a busy hour.
    if (!warned) logger.warn(`${budget / MB} MB of new images this hour: the next ones are not stored until ${new Date(hourFrom + HOUR_MS).toISOString()}`);
    warned = true;
    return false;
  }
  bytes += size;
  return true;
}

/** Counted once downloaded: a burst of requests is let in together, and none of it goes past the budget. */
export async function withinNewBytes(fetch: () => Promise<FetchOutcome>): Promise<FetchOutcome> {
  const outcome = await fetch();
  if (isNotModified(outcome) || takeNewBytes(outcome.body.length)) return outcome;
  throw new NewBytesSpent(outcome);
}
