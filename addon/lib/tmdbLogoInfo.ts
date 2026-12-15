import BetterSqlite3 from 'better-sqlite3';
import * as fs from 'node:fs';
import * as path from 'node:path';
import consola from 'consola';
import { LRUCache } from 'lru-cache';
import { envInt } from '../utils/envNumber';
import { DARK_BELOW, UnreadableLogo, measureLogo } from './logoBrightness';

/**
 * Language of a TMDB logo next to `logo` on catalog tiles and metas: `logoLang`
 * (TMDB iso_639_1, null when the logo has no language).
 *
 * Added right before the response, after every cache and after the art policy, so the
 * fields describe the logo actually sent, whichever code path picked it and however old
 * the cached tile is. A logo is looked up by its TMDB file name in a small SQLite file.
 * A title whose logo is not there yet has its images read once, straight from TMDB and
 * not through Redis, and the response waits for that only briefly. Logos from anywhere
 * but image.tmdb.org get no fields.
 *
 * A logo too dark for the dark screens of Melange (logoBrightness.ts; TMDB keeps black ones
 * for a light background) gives way, in the same place, to a light logo of the same title in
 * the same language, the first in the order of TMDB; with none, the tile goes without a logo
 * and Melange shows its name as text. Not to another language: Melange shows a logo only in
 * Russian. Each logo is measured once, the first time a tile carries it; one not measured yet
 * is sent as it is.
 */

const logger = consola.withTag('TMDB logos');

const CONCURRENCY = 6;
const QUEUE_LIMIT = 2000;
const RECHECK_MS = 86_400_000;
const RETRY_MS = 10 * 60_000;
/** A logo TMDB no longer has (404, 410) or gave as no image: measured again a day later. */
const GONE_RETRY_MS = 86_400_000;
const REOPEN_AFTER_MS = 10 * 60_000;
const BUSY_TIMEOUT_MS = 50;
const DEFAULT_WAIT_MS = 600;
/** Logos of a title measured at most at once in search of a light one in place of a dark one. */
const MEASURE_PER_TITLE = 4;

export interface LogoRow {
  file: string;
  lang: string | null;
  /** The title it belongs to (LogoTitle.k) and its place among its logos in TMDB; null in rows stored before them. */
  k?: string | null;
  pos?: number | null;
  /** Its share of lit pixels (logoBrightness.ts); null until measured, and while it cannot be. */
  lit?: number | null;
}

export interface LogoTitle {
  k: string;
  type: 'movie' | 'tv';
  id: string;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const TMDB_LOGO = /image\.tmdb\.org\/t\/p\/[^/]+\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)(?:[?#]|$)/;
const NUMERIC_ID = /^\d+$/;
const TMDB_STREMIO_ID = /^tmdb:(\d+)$/;

/** TMDB file name of a logo URL, raw or behind /poster-cache/logo/; null for any other host. */
export function logoFileOf(url: unknown): string | null {
  return typeof url === 'string' ? TMDB_LOGO.exec(url)?.[1] ?? null : null;
}

/** The TMDB title of a tile or meta: its `_tmdbId`, else a `tmdb:` id. */
export function titleOf(meta: any): LogoTitle | null {
  if (!meta || typeof meta !== 'object' || (meta.type !== 'movie' && meta.type !== 'series')) return null;
  const type = meta.type === 'series' ? 'tv' : 'movie';
  const ownId = String(meta._tmdbId ?? '');
  const id = NUMERIC_ID.test(ownId) ? ownId : TMDB_STREMIO_ID.exec(String(meta.id ?? ''))?.[1];
  return id ? { k: `${type}:${id}`, type, id } : null;
}

/** Logos of a TMDB images answer; "xx" (no language) is stored as null, like a missing language. */
export function logoRows(images: any): LogoRow[] {
  if (!Array.isArray(images?.logos)) return [];
  const rows: LogoRow[] = [];
  for (const logo of images.logos) {
    const file = /^\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)$/.exec(String(logo?.file_path ?? ''))?.[1];
    if (!file) continue;
    const lang = typeof logo.iso_639_1 === 'string' && logo.iso_639_1 && logo.iso_639_1 !== 'xx' ? logo.iso_639_1 : null;
    rows.push({ file, lang });
  }
  return rows;
}

export function isDark(row: LogoRow): boolean {
  return row.lit != null && row.lit < DARK_BELOW;
}

/**
 * The logo a tile carrying this one gets: itself when it is not dark, else the first light one
 * of the same language among the logos of its title (in TMDB order), else none.
 */
export function logoInPlaceOf(row: LogoRow, ofTitle: LogoRow[]): LogoRow | null {
  if (!isDark(row)) return row;
  return ofTitle.find((other) => other.file !== row.file && other.lang === row.lang && other.lit != null && !isDark(other)) ?? null;
}

/**
 * A copy of the meta with the logo language, or the meta itself when it is not known. `shown`:
 * the logo to send in place of this one (logoInPlaceOf), none to send the meta without a logo.
 */
export function withLogoFields(meta: any, row: LogoRow | undefined, shown: LogoRow | null = row ?? null): any {
  if (!row) return meta;
  if (!shown) {
    const { logo, logoLang, ...rest } = meta;
    return rest;
  }
  if (shown.file === row.file) return { ...meta, logoLang: shown.lang };
  return { ...meta, logo: String(meta.logo).replace(row.file, shown.file), logoLang: shown.lang };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface Store {
  db: BetterSqlite3.Database;
  read: BetterSqlite3.Statement;
  readTitle: BetterSqlite3.Statement;
  upsert: BetterSqlite3.Statement;
  forget: BetterSqlite3.Statement;
  setLit: BetterSqlite3.Statement;
}

let store: Store | null = null;
let openFailedUntil = 0;
let lastError = 0;

/** Logged at most once a minute: these fields are optional and must not flood the log. */
function warn(message: string): void {
  if (Date.now() - lastError > 60_000) {
    lastError = Date.now();
    logger.warn(message);
  } else {
    logger.debug(message);
  }
}

function openStore(): Store | null {
  if (store) return store;
  if (Date.now() < openFailedUntil) return null;
  const file = path.join(process.cwd(), 'addon', 'data', 'tmdblogos.sqlite');
  let db: BetterSqlite3.Database | null = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    db = new BetterSqlite3(file);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // A file made before logoW and logoH were dropped still has their columns w and h: unused.
    db.exec(`
      CREATE TABLE IF NOT EXISTS tmdb_logos (
        file TEXT PRIMARY KEY,
        lang TEXT
      ) WITHOUT ROWID;
    `);
    // k, pos and lit came with the dark logos (15.12.2026): rows from before have them null.
    const columns = new Set((db.prepare('PRAGMA table_info(tmdb_logos)').all() as Array<{ name: string }>).map((c) => c.name));
    for (const [name, type] of [['k', 'TEXT'], ['pos', 'INTEGER'], ['lit', 'REAL']]) {
      if (!columns.has(name)) db.exec(`ALTER TABLE tmdb_logos ADD COLUMN ${name} ${type}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS tmdb_logos_by_title ON tmdb_logos (k, pos)');
    store = {
      db,
      read: db.prepare('SELECT file, lang, k, pos, lit FROM tmdb_logos WHERE file IN (SELECT value FROM json_each(?))'),
      readTitle: db.prepare('SELECT file, lang, k, pos, lit FROM tmdb_logos WHERE k = ? ORDER BY pos'),
      upsert: db.prepare(`
        INSERT INTO tmdb_logos (file, lang, k, pos) VALUES (@file, @lang, @k, @pos)
        ON CONFLICT(file) DO UPDATE SET lang = excluded.lang, k = excluded.k, pos = excluded.pos
      `),
      // Gone from the title in TMDB: no longer a logo to give way to. The row stays for its language.
      forget: db.prepare('UPDATE tmdb_logos SET k = NULL, pos = NULL WHERE k = ? AND file NOT IN (SELECT value FROM json_each(?))'),
      setLit: db.prepare('UPDATE tmdb_logos SET lit = ? WHERE file = ?'),
    };
    logger.info(`TMDB logo store ready at ${file}`);
    return store;
  } catch (error) {
    try {
      db?.close();
    } catch {
      // already unusable
    }
    openFailedUntil = Date.now() + REOPEN_AFTER_MS;
    warn(`Could not open the TMDB logo store, trying again in 10 minutes: ${(error as Error).message}`);
    return null;
  }
}

function readRows(s: Store, files: string[]): Map<string, LogoRow> {
  const out = new Map<string, LogoRow>();
  if (files.length === 0) return out;
  for (const row of s.read.all(JSON.stringify(files)) as LogoRow[]) out.set(row.file, row);
  return out;
}

function readTitleRows(s: Store, k: string): LogoRow[] {
  return s.readTitle.all(k) as LogoRow[];
}

function rowsOfStem(stem: string): LogoRow[] | null {
  const s = openStore();
  if (!s) return null;
  try {
    return [...readRows(s, [`${stem}.png`, `${stem}.svg`]).values()];
  } catch (error) {
    warn(`Could not read the TMDB logo store: ${(error as Error).message}`);
    return null;
  }
}

/**
 * Whether a TMDB logo, by its file name without the extension, has been seen on a tile;
 * null when the store cannot be read.
 */
export function isKnownLogo(stem: string): boolean | null {
  const rows = rowsOfStem(stem);
  return rows && rows.length > 0;
}

/** Whether a TMDB logo, by its file name without the extension, is measured too dark; false when not known. */
export function isDarkLogo(stem: string): boolean {
  return (rowsOfStem(stem) ?? []).some(isDark);
}

// ---------------------------------------------------------------------------
// Queue: one TMDB images request per title, a few at a time
// ---------------------------------------------------------------------------

/** Titles read lately (a logo still missing then is not asked for again) or failed (retry time). */
const checked = new LRUCache<string, number>({ max: 50_000 });
const failed = new LRUCache<string, number>({ max: 20_000 });
/** Logos that could not be measured: retry time. */
const unmeasured = new LRUCache<string, number>({ max: 20_000 });
const inflight = new Map<string, Promise<void>>();
const waiting: Array<{ start: () => void }> = [];
let running = 0;

function mayReadTitle(k: string, now = Date.now()): boolean {
  return (checked.get(k) ?? 0) <= now - RECHECK_MS && (failed.get(k) ?? 0) <= now;
}

function mayMeasure(file: string, now = Date.now()): boolean {
  return (unmeasured.get(file) ?? 0) <= now;
}

/** Light logos of the title of a dark one still to measure, in the order they would be taken. */
function candidatesToMeasure(row: LogoRow, ofTitle: LogoRow[]): LogoRow[] {
  return ofTitle
    .filter((other) => other.file !== row.file && other.lang === row.lang && other.lit == null && mayMeasure(other.file))
    .slice(0, MEASURE_PER_TITLE);
}

/**
 * Whether a tile's logo has anything left to learn: its title's logos, its measure or a light one
 * in its place. What settle does, told ahead: the two change together, or a job runs on every
 * response for nothing, or a dark logo stays without the light one it could have.
 */
function hasWork(s: Store, file: string, row: LogoRow | undefined, title: LogoTitle | null): boolean {
  if (!row) return !!title && mayReadTitle(title.k);
  if (row.lit == null) return mayMeasure(file);
  if (!isDark(row)) return false;
  // Read again daily: TMDB may get a light logo for it, or lose the one in its place.
  if (title && mayReadTitle(title.k)) return true;
  // Gone from its title in TMDB (k forgotten), the tile still carries it: the tile's title.
  const k = row.k ?? title?.k;
  if (!k) return false;
  const ofTitle = readTitleRows(s, k);
  return !logoInPlaceOf(row, ofTitle) && candidatesToMeasure(row, ofTitle).length > 0;
}

function queue(key: string, job: () => Promise<void>): Promise<void> | undefined {
  const busy = inflight.get(key);
  if (busy) return busy;
  if (waiting.length >= QUEUE_LIMIT) return undefined;
  const done = new Promise<void>((resolve) => {
    waiting.push({ start: resolve });
  }).then(job);
  const settled = done.finally(() => {
    inflight.delete(key);
    running--;
    next();
  });
  inflight.set(key, settled);
  next();
  return settled;
}

function next(): void {
  while (running < CONCURRENCY && waiting.length > 0) {
    running++;
    waiting.shift()!.start();
  }
}

/** Measures a logo and keeps the measure; false when it could not be measured now. */
async function measure(s: Store, file: string): Promise<boolean> {
  let lit: number;
  try {
    lit = await measureLogo(file);
  } catch (error: any) {
    // Gone from TMDB or no image: left unmeasured, so shown as before the measure on its own tile
    // and never taken in place of a dark one; asked again a day later.
    const status = error?.status ?? error?.response?.status;
    const gone = error instanceof UnreadableLogo || status === 404 || status === 410;
    unmeasured.set(file, Date.now() + (gone ? GONE_RETRY_MS : RETRY_MS));
    warn(`Could not measure the logo ${file}: ${error?.message}`);
    return false;
  }
  try {
    s.setLit.run(lit, file);
  } catch (error) {
    unmeasured.set(file, Date.now() + RETRY_MS);
    throw error;
  }
  return true;
}

/**
 * All a title's tiles need to learn of their logos: the title's logos when a logo is missing or
 * dark (daily), the measure of each logo, and for a dark one the measures of the logos that may
 * take its place, until a light one. Told ahead by hasWork: the two change together. Never
 * rejects: a failure of one title must not leave the whole page without logoLang.
 */
async function settle(title: LogoTitle | null, files: string[], config: any): Promise<void> {
  try {
    await settleTitle(title, files, config);
  } catch (error) {
    warn(`Could not settle the logos of ${title?.k ?? files.join(',')}: ${(error as Error).message}`);
  }
}

async function settleTitle(title: LogoTitle | null, files: string[], config: any): Promise<void> {
  const s = openStore();
  if (!s) return;
  const measureNew = async () => {
    for (const row of readRows(s, files).values()) {
      if (row.lit == null && mayMeasure(row.file)) await measure(s, row.file);
    }
  };
  await measureNew();
  let rows = readRows(s, files);
  // Missing, or dark: the title's logos.
  if (title && mayReadTitle(title.k) && files.some((file) => {
    const row = rows.get(file);
    return !row || isDark(row);
  })) {
    await readTitle(title, config);
    await measureNew();
    rows = readRows(s, files);
  }
  for (const row of rows.values()) {
    const k = row.k ?? title?.k;
    if (!isDark(row) || !k) continue;
    const ofTitle = readTitleRows(s, k);
    if (logoInPlaceOf(row, ofTitle)) continue;
    for (const other of candidatesToMeasure(row, ofTitle)) {
      if (!(await measure(s, other.file))) continue;
      if (logoInPlaceOf(row, readTitleRows(s, k))) break;
    }
  }
}

async function readTitle(title: LogoTitle, config: any): Promise<void> {
  let images: any;
  try {
    images = await require('./getTmdb').titleImagesUncached(title.type, title.id, config);
  } catch (error) {
    failed.set(title.k, Date.now() + RETRY_MS);
    warn(`Could not read the logos of ${title.k}: ${(error as Error).message}`);
    return;
  }
  const rows = logoRows(images);
  try {
    const s = openStore();
    if (!s) throw new Error('store unavailable');
    s.db.transaction(() => {
      s.forget.run(title.k, JSON.stringify(rows.map((row) => row.file)));
      rows.forEach((row, pos) => s.upsert.run({ ...row, k: title.k, pos }));
    })();
    checked.set(title.k, Date.now());
  } catch (error) {
    failed.set(title.k, Date.now() + RETRY_MS);
    warn(`Could not store the logos of ${title.k}: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function waitFor(pending: Promise<void>[], ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(pending),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

type AddLogoInfo = (tiles: any[]) => any[];

const unchanged: AddLogoInfo = (tiles) => tiles;

async function lookUp(metas: any[], config: any): Promise<AddLogoInfo> {
  const files = metas.map((meta) => logoFileOf(meta?.logo));
  const wanted = [...new Set(files.filter((file): file is string => !!file))];
  if (wanted.length === 0) return unchanged;
  const s = openStore();
  if (!s) return unchanged;

  let rows = readRows(s, wanted);
  // One job a title: its tiles may carry several of its logos.
  const jobs = new Map<string, { title: LogoTitle | null; files: Set<string> }>();
  metas.forEach((meta, index) => {
    const file = files[index];
    if (!file) return;
    const title = titleOf(meta);
    if (!hasWork(s, file, rows.get(file), title)) return;
    const key = title?.k ?? `file:${file}`;
    const job = jobs.get(key) ?? { title, files: new Set<string>() };
    job.files.add(file);
    jobs.set(key, job);
  });
  const pending: Promise<void>[] = [];
  for (const [key, { title, files: own }] of jobs) {
    const done = queue(key, () => settle(title, [...own], config));
    if (done) pending.push(done);
  }
  const waitMs = envInt('TMDB_LOGO_INFO_WAIT_MS', DEFAULT_WAIT_MS, 0);
  if (pending.length > 0 && waitMs > 0) {
    await waitFor(pending, waitMs);
    rows = readRows(s, wanted);
  }
  // The logo a tile gets in place of its own. A dark one looks among its title's logos, or the
  // tile's title's when TMDB has dropped it from its own (k forgotten).
  const shownOf = new Map<string, LogoRow | null>();
  const shown = (meta: any, row: LogoRow): LogoRow | null => {
    if (!isDark(row)) return row;
    const k = row.k ?? titleOf(meta)?.k;
    const key = `${row.file}|${k ?? ''}`;
    if (!shownOf.has(key)) {
      let ofTitle: LogoRow[] = [];
      try {
        if (k) ofTitle = readTitleRows(s, k);
      } catch (error) {
        warn(`Could not read the TMDB logo store: ${(error as Error).message}`);
      }
      shownOf.set(key, logoInPlaceOf(row, ofTitle));
    }
    return shownOf.get(key)!;
  };

  return (tiles) => {
    let out = tiles;
    tiles.forEach((meta, index) => {
      // By the tile's own logo, not its place: another lookup may have rebuilt the list.
      const file = logoFileOf(meta?.logo);
      const row = file ? rows.get(file) : undefined;
      const nextMeta = row ? withLogoFields(meta, row, shown(meta, row)) : meta;
      if (nextMeta === meta) return;
      if (out === tiles) out = tiles.slice();
      out[index] = nextMeta;
    });
    return out;
  };
}

/**
 * Looks the logos of the tiles up, waiting briefly for new titles and measures, and gives back
 * what adds logoLang to these tiles or to copies of them, a dark logo replaced or taken away: so
 * another lookup that waits too can run on the same tiles at the same time.
 */
export async function lookUpTmdbLogoInfo(metas: any[], config: any): Promise<AddLogoInfo> {
  if (!Array.isArray(metas) || metas.length === 0) return unchanged;
  try {
    return await lookUp(metas, config);
  } catch (error) {
    warn(`Logos left without language: ${(error as Error).message}`);
    return unchanged;
  }
}

/** Tiles or metas with logoLang next to a TMDB logo, dark logos replaced or taken away; the same array when nothing changes. */
export async function withTmdbLogoInfo(metas: any[], config: any): Promise<any[]> {
  return (await lookUpTmdbLogoInfo(metas, config))(metas);
}
