import consola from 'consola';
import { LRUCache } from 'lru-cache';

/**
 * Melange: Russian names of actors TMDB names only in Latin («Sofia Wylie» → «София Уайли»), from Kinopoisk
 * (the owner's rule of 19.12.2026). A title with a kpId (kpData.ts, so after withKpData) and an actor in
 * app_extras.cast whose name has no Cyrillic is asked of the kp service (POST /staff): kp matches each name to
 * the nameEn of the title's kpu staff and gives the nameRu. kp asks kpu for a staff it has not stored in the
 * background and answers pending, so nothing waits for kpu: a name stays Latin until the staff is in.
 *
 * On the way out, after the caches, on copies (cached tiles may be shared): the cards and catalog pages keep
 * TMDB's names. Answers are kept here in memory, so a page of tiles asks kp once in KNOWN_MS. Off without
 * KP_SERVICE_URL. A name in another script (Korean, Japanese, Hindi) has no match: kpu's nameEn is Latin.
 */

const logger = consola.withTag('KP Cast');

const TIMEOUT_MS = 800; // kp answers from its SQLite; the tiles and the meta do not wait for kpu
const KNOWN_MS = 6 * 60 * 60 * 1000;
const PENDING_MS = 2 * 60 * 1000; // kp fetches the staff at 2.5 a second behind its cards
const FAILED_MS = 60 * 1000;
const MAX_ITEMS = 50; // kp's STAFF_ITEMS
const MAX_NAMES = 40; // kp's STAFF_NAMES
const MAX_NAME = 200;
const CYRILLIC = /[А-Яа-яЁё]/;
const KP_ID = /^[1-9][0-9]{0,9}$/;

interface Known {
  names: Map<string, string | null>; // a Latin name asked -> its Russian name, null when kp has none
  until: number;
}

const known = new LRUCache<string, Known>({ max: 20000 });
const pendingUntil = new LRUCache<string, number>({ max: 20000 });
let failedUntil = 0;
let lastWarned = 0;

function kpUrl(): string {
  return String(process.env.KP_SERVICE_URL || '').trim();
}

function warn(message: string): void {
  if (Date.now() - lastWarned > 60_000) {
    lastWarned = Date.now();
    logger.warn(message);
  } else {
    logger.debug(message);
  }
}

function kpOf(meta: any): string | null {
  const kp = String(meta?.kpId ?? '');
  return KP_ID.test(kp) ? kp : null;
}

/** The names of the meta's actors without Cyrillic, as kp takes them. */
export function latinNames(meta: any): string[] {
  const cast = meta?.app_extras?.cast;
  if (!Array.isArray(cast)) return [];
  const names = cast
    .map((actor: any) => actor?.name)
    .filter((name: unknown): name is string => typeof name === 'string' && name.trim() !== '' && name.length <= MAX_NAME && !CYRILLIC.test(name));
  return [...new Set(names)].slice(0, MAX_NAMES);
}

/** A copy of the meta with the Russian names put in; the meta itself when none is known. */
function withNames(meta: any, names: Map<string, string | null> | undefined): any {
  if (!names) return meta;
  const cast = meta.app_extras.cast;
  let changed = false;
  const next = cast.map((actor: any) => {
    const ru = typeof actor?.name === 'string' ? names.get(actor.name) : undefined;
    if (!ru) return actor;
    changed = true;
    return { ...actor, name: ru };
  });
  return changed ? { ...meta, app_extras: { ...meta.app_extras, cast: next } } : meta;
}

async function askKp(items: { kp: number; names: string[] }[]): Promise<unknown[]> {
  const res = await fetch(`${kpUrl().replace(/\/+$/, '')}/staff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const body: any = await res.json();
  if (!Array.isArray(body?.data) || body.data.length !== items.length) throw new Error('unexpected answer');
  return body.data;
}

/** Remember kp's answer to the names asked of a title. */
function remember(kp: string, asked: string[], answer: any, now: number): void {
  if (answer && answer.pending === true) {
    pendingUntil.set(kp, now + PENDING_MS);
    return;
  }
  const got = answer && typeof answer.names === 'object' && answer.names ? answer.names : {};
  const entry = known.get(kp);
  const names = entry && entry.until > now ? entry.names : new Map<string, string | null>();
  for (const name of asked) {
    const ru = got[name];
    names.set(name, typeof ru === 'string' && CYRILLIC.test(ru) && ru.length <= MAX_NAME ? ru : null);
  }
  known.set(kp, { names, until: now + KNOWN_MS });
  pendingUntil.delete(kp);
}

async function rename(metas: any[]): Promise<any[]> {
  const now = Date.now();
  const wanted = metas.map((meta) => {
    const kp = kpOf(meta);
    const names = kp ? latinNames(meta) : [];
    return kp && names.length > 0 ? { kp, names } : null;
  });
  const asks = new Map<string, Set<string>>();
  for (const want of wanted) {
    if (!want) continue;
    const entry = known.get(want.kp);
    const fresh = entry && entry.until > now ? entry.names : null;
    if (!fresh && (pendingUntil.get(want.kp) ?? 0) > now) continue;
    const missing = want.names.filter((name) => !fresh?.has(name));
    if (missing.length === 0) continue;
    const set = asks.get(want.kp) ?? new Set<string>();
    missing.forEach((name) => set.add(name));
    asks.set(want.kp, set);
  }
  if (asks.size > 0 && failedUntil <= now) {
    const items = [...asks].slice(0, MAX_ITEMS).map(([kp, names]) => ({ kp: Number(kp), names: [...names].slice(0, MAX_NAMES) }));
    try {
      const data = await askKp(items);
      items.forEach((item, i) => remember(String(item.kp), item.names, data[i], Date.now()));
    } catch (error) {
      failedUntil = Date.now() + FAILED_MS;
      warn(`Actors left in Latin: kp /staff ${(error as Error)?.name === 'TimeoutError' ? 'timed out' : (error as Error).message}`);
    }
  }
  let out = metas;
  wanted.forEach((want, index) => {
    if (!want) return;
    const entry = known.get(want.kp);
    const next = withNames(metas[index], entry && entry.until > Date.now() ? entry.names : undefined);
    if (next === metas[index]) return;
    if (out === metas) out = metas.slice();
    out[index] = next;
  });
  return out;
}

/** Tiles or a title's meta with Russian names for Latin ones of actors; the same array when there is nothing to change or no KP_SERVICE_URL. */
export async function withRussianCast(metas: any[]): Promise<any[]> {
  if (!Array.isArray(metas) || metas.length === 0 || !kpUrl()) return metas;
  try {
    return await rename(metas);
  } catch (error) {
    warn(`Actors left in Latin: ${(error as Error).message}`);
    return metas;
  }
}

/** For the tests. */
export function forgetAll(): void {
  known.clear();
  pendingUntil.clear();
  failedUntil = 0;
}
