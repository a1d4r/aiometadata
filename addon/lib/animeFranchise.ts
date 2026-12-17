import consola from 'consola';
import { allowsUnrated, hasAgeRatingCap, passesAgeRating } from '../utils/ageRating';
import { mapWithConcurrency } from '../utils/concurrency';
import { envInt } from '../utils/envNumber';

// Melange: the other titles of an anime's franchise (its seasons' show, films, specials with an IMDb
// id of their own), from the anime id maps alone, no AniList. One row of full metas, each of its own
// type, by `released`, the asked title among them:
//   catalog/(movie|series)/aiom.franchise/franchise=<tt>.json
// A meta carries `animeFranchise: {id, name}` when that row has another title; `id` is what to ask.
//
// Family: the maps' entries for the IMDb id (Fribb with animeApi, kitsu-imdb), every entry under the
// same TVDB or TMDB show, their IMDb ids. Entries with neither an AniList nor a MAL id are left out:
// they are compilations (Demon Slayer's recap films). A special the maps fold into the show's season 0
// (Kaguya-sama's "Stairway to Adulthood", tt39287518) or an entry with no IMDb id is looked up in IMDb's
// suggestions by its animeApi title, romaji as a rule, which IMDb knows as an alias. The films found by
// the maps bring their TMDB collection (Jujutsu Kaisen 0 brings the films TMDB keeps with it).

const logger = consola.withTag('AnimeFranchise');

export const FRANCHISE_CATALOG_ID = 'aiom.franchise';

const IMDB_ID = /^tt\d{1,10}$/;
const MAX_TITLES = 40;
const MAX_SEARCHES = 6;
const SEARCH_TTL = 7 * 24 * 60 * 60;
const SEARCH_TIMEOUT_MS = 2000;
// IMDb answers 400 to a long query; animeApi has titles of 236 characters.
const MAX_QUERY = 200;
// The VPS's IP is shared with imdbMatch and AIOStreams' title lookups: few at a time, and a pause
// after IMDb refuses (a bot check, a timeout) instead of asking again on every card.
const IMDB_AT_ONCE = 2;
const IMDB_PAUSE_MS = 5 * 60 * 1000;
// A miss builds up to MAX_TITLES full metas: one build per title at a time, a few at once for everyone.
const BUILDS_AT_ONCE = 3;
// The catalog waits for the searches this long; the meta and the franchise's name wait less, and
// what has not come keeps going into the cache for the next time.
const CATALOG_SEARCH_WAIT_MS = 2500;
const META_WAIT_MS = 300;

// `video` is left out: an OVA IMDb lists on its own (Kaguya-sama's, tt21599874) is in the show's season 0.
const SEARCH_QIDS: Record<string, Kind> = { movie: 'movie', tvMovie: 'movie', tvSeries: 'series', tvMiniSeries: 'series', tvSpecial: 'series' };

type Kind = 'movie' | 'series';

export interface Entry {
  anilist_id?: number | null;
  mal_id?: number | null;
  kitsu_id?: number | null;
  tvdb_id?: number | null;
  themoviedb_id?: number | null;
  themoviedb_type?: string | null;
  type?: string | null;
  season?: { tvdb?: number | null } | null;
  imdb_ids?: string[];
}

export interface Maps {
  byImdb(imdbId: string): Entry[];
  byKitsu(kitsuId: number): Entry | null;
  byTvdb(tvdbId: number): Entry[];
  byTmdbTv(tmdbId: number): Entry[];
  kitsuImdb(kitsuId: number): string | null;
  kitsuIdsOfImdb(imdbId: string): number[];
  titleOf(entry: Entry): string | null;
  /** Movie or series by Wikidata's tables, if they know the id. */
  kindOf(imdbId: string): Kind | null;
}

export interface Member { id: string; type: Kind }
export interface Search { key: string; query: string }
export interface Family { members: Member[]; searches: Search[]; root: string | null }
export interface Suggestion { id: string; qid: string; title: string }

const movieLike = (entry: Entry): boolean =>
  entry.themoviedb_type ? entry.themoviedb_type === 'movie' : String(entry.type || '').toUpperCase() === 'MOVIE';

/** The franchise of an IMDb id by the maps, or null when the maps do not know it. */
export function familyOf(imdbId: string, maps: Maps): Family | null {
  const start = new Set<Entry>(maps.byImdb(imdbId));
  for (const kitsuId of maps.kitsuIdsOfImdb(imdbId)) {
    const entry = maps.byKitsu(kitsuId);
    if (entry) start.add(entry);
  }
  if (!start.size) return null;

  const family = new Set<Entry>(start);
  for (const entry of start) {
    if (entry.tvdb_id) for (const sibling of maps.byTvdb(entry.tvdb_id)) family.add(sibling);
    if (entry.themoviedb_type === 'tv' && entry.themoviedb_id) for (const sibling of maps.byTmdbTv(entry.themoviedb_id)) family.add(sibling);
  }

  const kept = [...family].filter((entry) => entry.anilist_id || entry.mal_id);
  const claims = new Map<string, Kind[]>();
  const idsOf = new Map<Entry, string[]>();
  for (const entry of kept) {
    const byKitsu = entry.kitsu_id ? maps.kitsuImdb(entry.kitsu_id) : null;
    const ids = [...new Set([...(entry.imdb_ids || []), ...(byKitsu ? [byKitsu] : [])])].filter((id) => IMDB_ID.test(id));
    idsOf.set(entry, ids);
    for (const id of ids) {
      if (!claims.has(id)) claims.set(id, []);
      claims.get(id)!.push(movieLike(entry) ? 'movie' : 'series');
    }
  }
  // Wikidata first: Fribb calls Lupin III's TV films specials. Else a film no show entry claims; the
  // show's own id is a series even where a film entry is folded into it.
  const members: Member[] = [...claims].map(([id, kinds]) => ({
    id,
    type: maps.kindOf(id) ?? (kinds.every((kind) => kind === 'movie') ? 'movie' : 'series'),
  }));
  const shows = new Set(members.filter((member) => member.type === 'series').map((member) => member.id));

  const searches: Search[] = [];
  for (const entry of kept) {
    const ids = idsOf.get(entry)!;
    const inSeasonZero = entry.season?.tvdb === 0 && !movieLike(entry) && ids.length > 0 && ids.every((id) => shows.has(id));
    if (ids.length && !inSeasonZero) continue;
    const query = maps.titleOf(entry);
    if (query) searches.push({ key: entry.anilist_id ? `al:${entry.anilist_id}` : `mal:${entry.mal_id}`, query });
  }
  // AniList numbers grow with time: the newest specials first.
  searches.sort((a, b) => Number(b.key.split(':')[1]) - Number(a.key.split(':')[1]) || a.key.localeCompare(b.key));

  let root: string | null = null;
  for (const member of members) {
    if (member.type === 'series' && (!root || claims.get(member.id)!.length > claims.get(root)!.length)) root = member.id;
  }
  // An entry point with neither AniList nor MAL id (a recap film) is not in its own row: no franchise.
  if (!members.some((member) => member.id === imdbId)) return null;
  return { members: members.slice(0, MAX_TITLES), searches: searches.slice(0, MAX_SEARCHES), root };
}

const words = (text: string): Set<string> =>
  new Set(String(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((word) => word.length >= 4));

/**
 * IMDb's first suggestion only, if the maps do not know it and it shares two words with the query.
 * Past the first, IMDb offers anything with a word in common: the OVA of Kaguya-sama came first as
 * a video and second as the live-action film of the same name.
 */
export function pickSuggestion(suggestions: Suggestion[], query: string, known: (imdbId: string) => boolean): Member | null {
  const first = suggestions[0];
  const type = first && SEARCH_QIDS[first.qid];
  if (!type || !IMDB_ID.test(first.id) || known(first.id)) return null;
  const asked = words(query);
  const shared = [...words(first.title)].filter((word) => asked.has(word)).length;
  return shared >= Math.min(2, asked.size) && shared > 0 ? { id: first.id, type } : null;
}

export class GateBusy extends Error {}

/**
 * A tiny gate: at most `size` at once, the rest wait in line. With `maxLine`, a newcomer past that
 * many waiting is refused (GateBusy); with `maxWaitMs`, one that waited longer is refused when its
 * turn comes, its client long gone (the place passes on).
 */
export function gate(size: number, maxLine = Infinity, maxWaitMs = Infinity) {
  let busy = 0;
  const line: (() => void)[] = [];
  const release = () => {
    const next = line.shift();
    if (next) next();
    else busy--;
  };
  return async <T>(run: () => Promise<T>): Promise<T> => {
    // A freed place passes straight to the next in line, so a newcomer never slips in between.
    if (busy >= size) {
      if (line.length >= maxLine) throw new GateBusy('gate line full');
      const asked = Date.now();
      await new Promise<void>((resolve) => line.push(resolve));
      if (Date.now() - asked > maxWaitMs) {
        release();
        throw new GateBusy('waited too long');
      }
    } else busy++;
    try {
      return await run();
    } finally {
      release();
    }
  };
}

const imdbGate = gate(IMDB_AT_ONCE);
let imdbPausedUntil = 0;

/** null while IMDb is paused: answered quietly, kept out of the cache by the classifier. */
async function fetchSuggestions(query: string): Promise<Suggestion[] | null> {
  if (Date.now() < imdbPausedUntil) return null;
  const { httpGet } = require('../utils/httpClient');
  const url = `https://v3.sg.media-imdb.com/suggestion/titles/x/${encodeURIComponent(query.replace(/\s+/g, ' ').trim())}.json?includeVideos=0`;
  const response: any = await imdbGate(() => (Date.now() < imdbPausedUntil ? null : httpGet(url, { timeout: SEARCH_TIMEOUT_MS })))
    .catch((error: any) => {
      imdbPausedUntil = Date.now() + IMDB_PAUSE_MS;
      throw error;
    });
  if (response === null) return null;
  const entries = response?.data?.d;
  // IMDb answers a bot check with a 2xx and no body: not a miss, so not cached.
  if (!Array.isArray(entries)) {
    imdbPausedUntil = Date.now() + IMDB_PAUSE_MS;
    throw new Error(`IMDb gave no suggestions (status ${response?.status})`);
  }
  return entries
    .filter((entry: any) => typeof entry?.id === 'string' && typeof entry.qid === 'string')
    .map((entry: any) => ({ id: entry.id, qid: entry.qid, title: String(entry.l || ''), rank: typeof entry.rank === 'number' ? entry.rank : Number.MAX_SAFE_INTEGER }))
    .sort((a: any, b: any) => a.rank - b.rank);
}

function liveMaps(): Maps {
  const mapper = require('./id-mapper');
  return {
    byImdb: (imdbId) => mapper.getSiblingsByImdbId(imdbId),
    byKitsu: (kitsuId) => mapper.getMappingByKitsuId(kitsuId),
    byTvdb: (tvdbId) => mapper.getSiblingsByTvdbId(tvdbId),
    byTmdbTv: (tmdbId) => mapper.getSeriesMappingsByTmdbId(tmdbId),
    kitsuImdb: (kitsuId) => mapper.getKitsuToImdbMapping(kitsuId)?.imdb_id || null,
    kitsuIdsOfImdb: (imdbId) => mapper.getKitsuToImdbMappingsByImdbId(imdbId).map((row: any) => row.kitsu_id),
    titleOf: (entry) => mapper.getAnimeApiTitle(entry),
    kindOf: (imdbId) => {
      try {
        const tables = require('./id-mappings');
        const movie = !!tables.getMovieByImdb(imdbId);
        const series = !!tables.getSeriesByImdb(imdbId);
        return movie === series ? null : movie ? 'movie' : 'series';
      } catch {
        return null;
      }
    },
  };
}

const knownTo = (maps: Maps) => (imdbId: string): boolean => maps.byImdb(imdbId).length > 0 || maps.kitsuIdsOfImdb(imdbId).length > 0;

/**
 * The cache's own classifier calls any value without metas an empty result and keeps it 60 s:
 * a found id and a miss alike are kept SEARCH_TTL. Errors are thrown past it, never cached.
 */
export const searchCacheClassifier = (result: any, error?: unknown) =>
  (error || result?.paused ? { type: 'SKIP_CACHE', ttl: 0 } : { type: 'SUCCESS', ttl: null });

function searchOne(search: Search, maps: Maps): Promise<Member | null> {
  if (search.query.length > MAX_QUERY) return Promise.resolve(null);
  const { cacheWrapGlobal } = require('./getCache');
  return cacheWrapGlobal(`anime-franchise:s0:v1:${search.key}`, async () => {
    const suggestions = await fetchSuggestions(search.query);
    if (!suggestions) return { paused: true, found: null };
    const found = pickSuggestion(suggestions, search.query, knownTo(maps));
    return found ? { found } : { found: null };
  }, SEARCH_TTL, { maxRetries: 0, resultClassifier: searchCacheClassifier })
    .then((cached: any) => cached?.found ?? null)
    .catch((error: any) => {
      logger.debug(`IMDb search for ${search.key} failed: ${error?.message || error}`);
      return null;
    });
}

/** What the searches found within `waitMs`; the rest still lands in the cache. */
async function searchHits(family: Family, maps: Maps, waitMs: number): Promise<Member[]> {
  if (!family.searches.length) return [];
  const results: (Member | null)[] = new Array(family.searches.length).fill(null);
  const all = Promise.all(family.searches.map((search, i) => searchOne(search, maps).then((hit) => { results[i] = hit; })));
  await Promise.race([all, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
  const seen = new Set(family.members.map((member) => member.id));
  return results.filter((hit): hit is Member => !!hit && !seen.has(hit.id) && !!seen.add(hit.id));
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms).unref?.())]);
}

const imdbIdOf = (meta: any): string | null =>
  [meta?.imdb_id, meta?._imdbId, meta?.id].find((value) => typeof value === 'string' && IMDB_ID.test(value)) || null;

async function collectionParts(config: any, collectionId: string): Promise<string[]> {
  const id = /^tmdb\.collection\.(\d+)$/.exec(collectionId)?.[1];
  if (!id) return [];
  const { collectionInfo } = require('./getTmdb');
  const collection = await collectionInfo({ id, language: config?.language || 'en-US' }, config).catch(() => null);
  const parts = Array.isArray(collection?.parts) ? collection.parts : [];
  // Released only, as the collection row of the shared config has it (hideUnreleased): Demon Slayer's
  // collection lists Infinity Castle 2 and 3 with no date.
  const today = new Date().toISOString().slice(0, 10);
  return parts
    .filter((part: any) => Number.isSafeInteger(part?.id) && !part.adult && part.release_date && part.release_date <= today)
    .map((part: any) => String(part.id));
}

/** The TMDB collections of the films the maps found: a recap film (no AniList entry) would bring all of its kind. */
export function collectionsOf(metas: any[], members: Member[]): string[] {
  const fromMaps = new Set(members.map((member) => member.id));
  return [...new Set<string>(metas
    .filter((meta) => meta?.type === 'movie' && fromMaps.has(imdbIdOf(meta) || '') && meta.belongsToCollection?.id)
    .map((meta) => meta.belongsToCollection.id))];
}

/** TMDB movie ids of collection parts not in the row yet, once each. */
export function missingParts(metas: any[], parts: string[]): string[] {
  const have = new Set(metas.filter((meta) => meta?.type === 'movie' && meta._tmdbId).map((meta) => String(meta._tmdbId)));
  return [...new Set(parts)].filter((tmdbId) => !have.has(tmdbId));
}

export function byReleased(metas: any[]): any[] {
  const key = (meta: any): string => (typeof meta?.released === 'string' && meta.released) || '9999';
  return [...metas].sort((a, b) => key(a).localeCompare(key(b)));
}

// Shed load as pick does: past 6 waiting, or after 5 s in line, a row is answered empty and not built.
const buildGate = gate(BUILDS_AT_ONCE, 6, 5000);
const building = new Map<string, Promise<any[]>>();

export function franchiseCatalogMetas(userUUID: string, config: any, sourceId: string): Promise<any[]> {
  if (!IMDB_ID.test(sourceId)) return Promise.resolve([]);
  const key = `${userUUID}:${config?.language || ''}:${sourceId}`;
  const running = building.get(key);
  if (running) return running;
  const run = buildGate(() => buildRow(userUUID, config, sourceId))
    .catch((error) => {
      if (!(error instanceof GateBusy)) throw error;
      logger.debug(`Franchise of ${sourceId} not built: ${error.message}`);
      return [];
    })
    .finally(() => building.delete(key));
  building.set(key, run);
  return run;
}

async function buildRow(userUUID: string, config: any, sourceId: string): Promise<any[]> {
  const maps = liveMaps();
  const family = familyOf(sourceId, maps);
  if (!family) return [];
  const hits = await searchHits(family, maps, CATALOG_SEARCH_WAIT_MS);
  const wanted = [...family.members, ...hits].slice(0, MAX_TITLES);
  if (wanted.length < 2) return [];

  const { previewMeta } = require('./titleCards');
  const { projectMetaForCatalogCache } = require('./getCache');
  const concurrency = envInt('TITLE_CARD_CONCURRENCY', 8, 1);
  const build = (type: Kind, id: string) => previewMeta(config, userUUID, type, id).catch(() => null);
  const metas: any[] = await mapWithConcurrency(wanted, concurrency, (member: Member) => build(member.type, member.id));

  const collections = collectionsOf(metas, family.members);
  if (collections.length) {
    const parts = missingParts(metas, (await Promise.all(collections.map((id) => collectionParts(config, id)))).flat())
      .slice(0, Math.max(0, MAX_TITLES - metas.length));
    metas.push(...await mapWithConcurrency(parts, concurrency, (tmdbId: string) => build('movie', `tmdb:${tmdbId}`)));
  }

  const capped = hasAgeRatingCap(config);
  const unrated = allowsUnrated(config);
  const seen = new Set<string>();
  const rows = byReleased(metas.filter((meta) => {
    if (!meta?.id || seen.has(meta.id)) return false;
    seen.add(meta.id);
    return !capped || passesAgeRating(meta.app_extras?.certification || meta.certification || null, meta.type, String(config.ageRating), unrated);
  }));
  return rows.length > 1 ? rows.map(projectMetaForCatalogCache) : [];
}

/** For the meta route: adds `animeFranchise` when the franchise row has another title. */
export async function lookUpAnimeFranchise(metas: any[], config: any, userUUID: string): Promise<(metas: any[]) => any[]> {
  const unchanged = (list: any[]) => list;
  const meta = metas.length === 1 ? metas[0] : null;
  const imdbId = imdbIdOf(meta);
  if (!imdbId || (meta.type !== 'movie' && meta.type !== 'series')) return unchanged;
  try {
    const maps = liveMaps();
    const family = familyOf(imdbId, maps);
    if (!family) return unchanged;
    const others = family.members.some((member) => member.id !== imdbId) || (await searchHits(family, maps, META_WAIT_MS)).length > 0;
    if (!others) return unchanged;
    let name = meta.name;
    if (family.root && family.root !== imdbId) {
      const { previewMeta } = require('./titleCards');
      const show: any = await within<any>(previewMeta(config, userUUID, 'series', family.root), META_WAIT_MS);
      name = show?.name || name;
    }
    const field = { id: imdbId, ...(name ? { name } : {}) };
    // By place, not by identity: the other hooks copy the meta before this one applies.
    return (list) => list.map((item, i) => (i === 0 && item ? { ...item, animeFranchise: field } : item));
  } catch (error: any) {
    logger.debug(`Franchise of ${imdbId} failed: ${error?.message || error}`);
    return unchanged;
  }
}
