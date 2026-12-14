/**
 * The Cinemeta (IMDb) number of each episode of a TMDB-built series, on its meta.
 *
 * Stream addons, Stremio and the Dune's own cards ask for an episode as <imdb>:<season>:<episode>
 * in Cinemeta's numbering. TMDB numbers some shows differently (One Piece runs 1..1180 across arcs,
 * Cinemeta has 8 episodes in its first season), and the series builder writes TMDB's numbers into
 * the video id whenever Cinemeta has a season of that number at all. Here every episode is matched
 * to Cinemeta's by air date, keeping both orders, and an episode with a match gets:
 *   id                       <imdb>:<cinemeta season>:<cinemeta episode>
 *   imdbSeason, imdbEpisode  the same pair
 * Every episode outside season 0 gets absoluteEpisode, its place in TMDB's order (what files in a
 * pack are numbered by). An episode without a match keeps the id the builder gave it (TMDB's
 * numbers, another IMDb title, kitsu:), so a show Cinemeta has not caught up with is asked for as
 * before, and a client tells a confirmed pair by imdbSeason. meta.imdbPairs says whether Cinemeta
 * answered with at least one pair; without it the meta goes out as built.
 *
 * Runs on the way out, after the meta caches, on a copy: the pairs follow Cinemeta's own day-long
 * cache, and nothing here needs a cache cleared when it changes.
 *
 * No Cinemeta host has the right layout for every show. v3 has TVDB's, which anime need (TMDB runs
 * The Apothecary Diaries as one season of 60), while cinemeta-live serves a copy of TMDB's. TVDB
 * joins some two-part episodes into one (The Crimson Rivers: 4 a season, TMDB and the streams 8),
 * and then one part of two pairs. So when v3 leaves many of TMDB's episodes within its dates
 * without a pair (manyHoles), cinemeta-live is asked too, and taken when it leaves fewer of those
 * same episodes without one (preferLive).
 * Not when v3 has more regular seasons than TMDB: that is TVDB splitting anime into cours, and
 * cinemeta-live would pair every episode with itself however many holes v3 leaves (recaps TMDB
 * counts as episodes and TVDB moves to season 0).
 *
 * TMDB also keeps in one series some anime IMDb splits into two titles (Bleach: TMDB S2, the 50
 * episodes of Thousand-Year Blood War, is IMDb's tt14986406 S1-S4), and the series' Cinemeta has
 * no pair for them. For an anime, the episodes out without a pair are looked up in kitsu-imdb
 * (titlesOf); those in another title pair by date with that title's Cinemeta, when at least one
 * date matches, and get
 *   id                                               <other title>:<its season>:<its episode>
 *   tailImdbId, tailImdbSeason, tailImdbEpisode      the other title and the pair in it
 * and no imdbSeason/imdbEpisode: a client that reads those as a pair in the series' own title
 * (Melange 0.81.0) hides the tail as before. When the tail is not looked up within the wait while
 * the series' own pairs are there, meta.imdbTail is "late", so that a client holds the meta briefly.
 * This tail is paired before cinemeta-live is weighed: live pairs it with itself, and would win
 * by those pairs.
 */

import { LRUCache } from 'lru-cache';

const DAY_MS = 24 * 60 * 60 * 1000;
// TMDB and Cinemeta put an episode a day or two apart (time zones, a first airing elsewhere).
const MATCH_WINDOW_MS = 3 * DAY_MS;
// One more matched episode always outweighs any spread of dates within the window (up to 4320
// minutes an episode, so up to ~2 million episodes), and sums stay exact below 2^53.
const MATCH_WEIGHT = 1e10;
// Cinemeta puts episodes it has no dates for on one day, seconds apart (Изгой: S6E4 and stand-ins
// S7E1..S8E4 on 2026-12-21 00:00:00..08). Dates are compared by the minute they fall in, so up to
// 60 such stand-ins are as far from an episode (seconds would make the latest the closest), and
// among candidates as far the one with the same season and episode wins, rather than the latest.
// Half a minute: it never outweighs a minute closer on any one episode, and sums stay exact
// (multiples of 0.5, below 2^52 with a chain of at most MAX_CANDIDATES matches).
const SAME_NUMBER_BONUS = 0.5;
const minuteOf = (t: number) => Math.floor(t / 60000);
// Dates within the window, all pairs: a weekly show has about one per episode, a daily one seven.
// Thousands of episodes on one date would make millions; that show skips the date match instead
// (fillGaps still pairs it by position when both lists are as long, as with no dates at all).
const MAX_CANDIDATES = 200_000;

interface Ep { season: number; episode: number; date: number | null }
type Pair = [number, number];

function dateOf(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function isNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0;
}

function byNumber(a: Ep, b: Ep): number {
  return a.season - b.season || a.episode - b.episode;
}

/**
 * The longest chain of date matches that keeps the order of both lists, the closest dates among
 * equally long chains. Pairs of indexes into `a` and `b`, in order.
 */
function chainByDate(a: Ep[], b: Ep[]): Pair[] {
  const byDate = b.map((ep, j) => ({ j, date: ep.date })).filter((x): x is { j: number; date: number } => x.date !== null)
    .sort((x, y) => x.date - y.date);
  const candidates: { i: number; j: number; w: number }[] = [];
  for (let i = 0; i < a.length; i++) {
    const date = a[i].date;
    if (date === null) continue;
    let lo = 0;
    let hi = byDate.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byDate[mid].date < date - MATCH_WINDOW_MS) lo = mid + 1; else hi = mid;
    }
    for (let k = lo; k < byDate.length && byDate[k].date <= date + MATCH_WINDOW_MS; k++) {
      if (candidates.length >= MAX_CANDIDATES) return [];
      const same = b[byDate[k].j].season === a[i].season && b[byDate[k].j].episode === a[i].episode;
      candidates.push({ i, j: byDate[k].j, w: MATCH_WEIGHT - Math.abs(minuteOf(byDate[k].date) - minuteOf(date)) + (same ? SAME_NUMBER_BONUS : 0) });
    }
  }
  // Heaviest chain increasing in both i and j: by i, and within one i by j falling, so that one
  // episode of `a` can not chain to itself; a Fenwick tree keeps the best chain ending below each j.
  candidates.sort((x, y) => x.i - y.i || y.j - x.j);
  const size = b.length;
  const treeValue = new Float64Array(size + 1);
  const treeAt = new Int32Array(size + 1).fill(-1);
  const value = new Float64Array(candidates.length);
  const prev = new Int32Array(candidates.length).fill(-1);
  let best = -1;
  candidates.forEach((c, n) => {
    let v = 0;
    let at = -1;
    for (let k = c.j; k > 0; k -= k & -k) {
      if (treeValue[k] > v) { v = treeValue[k]; at = treeAt[k]; }
    }
    value[n] = v + c.w;
    prev[n] = at;
    for (let k = c.j + 1; k <= size; k += k & -k) {
      if (value[n] > treeValue[k]) { treeValue[k] = value[n]; treeAt[k] = n; }
    }
    if (best < 0 || value[n] > value[best]) best = n;
  });
  const chain: Pair[] = [];
  for (let n = best; n >= 0; n = prev[n]) chain.push([candidates[n].i, candidates[n].j]);
  return chain.reverse();
}

// How many matches a gap may reach across to even out (see fillGaps).
const MAX_ANCHORS_ACROSS = 3;

/**
 * Between two matches, and before the first or after the last, as many unmatched episodes on
 * both sides are the same episodes in the same order: their dates disagree, or one side has none.
 * A wrong date can also match an episode to its neighbour (two episodes aired the same day on one
 * side), leaving one gap short on one side and the next short on the other. Such a match is
 * dropped when the gaps around it even out, up to MAX_ANCHORS_ACROSS matches away, between two
 * real matches only: the ends of the lists hold no such evidence (a two-part premiere one side
 * and an extra undated episode in the other's tail even out too, and would shift every pair).
 */
function fillGaps(chain: Pair[], aLength: number, bLength: number): Pair[] {
  const anchors: Pair[] = [[-1, -1], ...chain, [aLength, bLength]];
  const last = anchors.length - 1;
  const filled: Pair[] = [];
  let k = 0;
  while (k < last) {
    const [i0, j0] = anchors[k];
    const reach = k === 0 ? k + 1 : Math.max(k + 1, Math.min(last - 1, k + 1 + MAX_ANCHORS_ACROSS));
    let t = k + 1;
    while (t <= reach && anchors[t][0] - i0 !== anchors[t][1] - j0) t++;
    if (t > reach) t = k + 1;
    else for (let d = 1; i0 + d < anchors[t][0]; d++) filled.push([i0 + d, j0 + d]);
    if (t < last) filled.push(anchors[t]);
    k = t;
  }
  return filled;
}

function episodesOf(videos: any[], season0: boolean): Ep[] {
  return videos
    .filter((v) => v && isNumber(v.season) && isNumber(v.episode) && (v.season === 0) === season0)
    .map((v) => ({ season: v.season, episode: v.episode, date: dateOf(v.released) }));
}

/**
 * TMDB "season:episode" -> Cinemeta pair. `anchored`: regular episodes pair only when at least one
 * date matches; otherwise fillGaps pairs two lists as long by position, whatever their dates.
 */
export function cinemetaPairs(videos: any[], cinemetaVideos: any[], anchored = false): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  const keep = (a: Ep[], b: Ep[], chain: Pair[]) => {
    for (const [i, j] of chain) pairs.set(`${a[i].season}:${a[i].episode}`, [b[j].season, b[j].episode]);
  };
  const regular = episodesOf(videos, false).sort(byNumber);
  const cinRegular = episodesOf(cinemetaVideos, false).sort(byNumber);
  const chain = chainByDate(regular, cinRegular);
  if (chain.length || !anchored) keep(regular, cinRegular, fillGaps(chain, regular.length, cinRegular.length));
  const specials = episodesOf(videos, true);
  const cinSpecials = episodesOf(cinemetaVideos, true);
  keep(specials, cinSpecials, matchSpecials(specials, cinSpecials));
  return pairs;
}

/**
 * Specials have no order both sides share, and several often air the same day (Breaking Bad's
 * five webisodes, Doctor Who's Christmas episode with its Extra), where dates alone pair them
 * crosswise. A special pairs with one aired within the window that has its number (the two often
 * number specials alike), else with the only one in the window, when nothing else in the window
 * could take either. Anything less certain stays unpaired: a hidden special beats wrong streams.
 */
function matchSpecials(a: Ep[], b: Ep[]): Pair[] {
  const near = (x: Ep, y: Ep) => x.date !== null && y.date !== null && Math.abs(x.date - y.date) <= MATCH_WINDOW_MS;
  const result: Pair[] = [];
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  a.forEach((x, i) => {
    const j = b.findIndex((y) => y.episode === x.episode && near(x, y));
    if (j >= 0) { result.push([i, j]); usedA.add(i); usedB.add(j); }
  });
  const open = (i: number) => b.map((_, j) => j).filter((j) => !usedB.has(j) && near(a[i], b[j]));
  a.forEach((x, i) => {
    if (usedA.has(i)) return;
    const js = open(i);
    if (js.length !== 1) return;
    const rivals = a.filter((y, k) => k !== i && !usedA.has(k) && near(y, b[js[0]]));
    if (rivals.length === 0) result.push([i, js[0]]);
  });
  return result;
}

// A share of TMDB's episodes out within Cinemeta's dates left without a pair, above which v3's
// layout is checked against cinemeta-live's. Of 57 shows of all kinds on 2026-12-14 (western,
// French, Russian, 13 anime, One Piece and Detective Conan): The Crimson Rivers left 18 of 32
// (56%), Profilage 15 of 102 (15%: the same layout, its last two seasons dated weeks apart, some
// paired with the wrong episode), the next Cassandre 2 of 38 (5.3%), Columbo 3 of 62 (4.8%, a
// layout of its own on each host), One Piece 1 of 1180; 52 none. No anime left any.
export const HOLES_SHARE = 0.1;

/**
 * Whether more than HOLES_SHARE of TMDB's episodes out (dated, not after `now`) that fall within
 * Cinemeta's dates have no pair. Episodes after Cinemeta's last date (a season it has not caught
 * up with, Изгой) or before its first are not counted: no layout pairs them.
 */
export function manyHoles(videos: any[], cinemetaVideos: any[], pairs: Map<string, Pair>, now = Date.now()): boolean {
  const { holes, within } = holesWithin(videos, cinemetaVideos, pairs, now);
  return holes > within * HOLES_SHARE;
}

/** TMDB's episodes out within Cinemeta's dates (as manyHoles counts them), and those without a pair. */
function holesWithin(videos: any[], cinemetaVideos: any[], pairs: Map<string, Pair>, now: number): { holes: number; within: number } {
  const dates = episodesOf(cinemetaVideos, false).map((e) => e.date).filter((d): d is number => d !== null);
  if (!dates.length) return { holes: 0, within: 0 };
  const first = Math.min(...dates) - MATCH_WINDOW_MS;
  const last = Math.max(...dates) + MATCH_WINDOW_MS;
  const within = episodesOf(videos, false).filter((e) => e.date !== null && e.date <= now && e.date >= first && e.date <= last);
  return { holes: within.filter((e) => !pairs.has(`${e.season}:${e.episode}`)).length, within: within.length };
}

/** How many regular seasons (not 0) the videos have. */
function regularSeasons(videos: any[]): number {
  return new Set(episodesOf(videos, false).map((e) => e.season)).size;
}

/**
 * Whether cinemeta-live's pairs are taken over `pairs` (v3's, with the tail's), by one rule for
 * asking and for taking: v3 has no more regular seasons than TMDB, leaves many holes (manyHoles),
 * and live leaves fewer holes among the same episodes, TMDB's out within v3's dates. Pairs past
 * v3's dates count on neither side: they fill no hole. Without `liveVideos` (not asked yet),
 * whether live could be taken at all.
 */
export function preferLive(videos: any[], v3Videos: any[], pairs: Map<string, Pair>, liveVideos?: any[], now = Date.now()): boolean {
  if (regularSeasons(v3Videos) > regularSeasons(videos) || !manyHoles(videos, v3Videos, pairs, now)) return false;
  if (!liveVideos) return true;
  return holesWithin(videos, v3Videos, cinemetaPairs(videos, liveVideos), now).holes < holesWithin(videos, v3Videos, pairs, now).holes;
}

/** An episode's pair in another IMDb title than the series' own (the tail of an anime). */
export interface TailPair { imdbId: string; season: number; episode: number }

/**
 * The videos of a series with its Cinemeta pairs and TMDB order; `imdbId` is the series' own,
 * `tail` the pairs in other titles ("season:episode" of TMDB), for episodes without one of its own.
 * Without a match an episode keeps the builder's id, unless that id names the Cinemeta episode
 * another episode was matched to (two videos would share an id, and streams would be the other
 * one's): it becomes tmdb:<tmdbId>:S:E. A Cinemeta number nobody took stays: it is often the same
 * episode, still undated or behind a placeholder. The builder's fallback for a season IMDb lacks
 * also drops the "tmdb:" of a TMDB id ("57041:11:1"); it gets it back.
 */
export function pairVideos(videos: any[], cinemetaVideos: any[], imdbId: string, tmdbId: string | null, tail?: Map<string, TailPair>): any[] {
  const pairs = cinemetaPairs(videos, cinemetaVideos);
  const order = new Map<string, number>();
  episodesOf(videos, false).sort(byNumber).forEach((e, n) => order.set(`${e.season}:${e.episode}`, n + 1));
  const taken = new Set([...pairs.values()].map(([s, e]) => `${s}:${e}`));
  return videos.map((v) => {
    if (!v || !isNumber(v.season) || !isNumber(v.episode)) return v;
    const key = `${v.season}:${v.episode}`;
    const out: any = { ...v };
    const pair = pairs.get(key);
    const other = pair ? undefined : tail?.get(key);
    if (pair) {
      out.id = `${imdbId}:${pair[0]}:${pair[1]}`;
      out.imdbSeason = pair[0];
      out.imdbEpisode = pair[1];
    } else if (other) {
      out.id = `${other.imdbId}:${other.season}:${other.episode}`;
      out.tailImdbId = other.imdbId;
      out.tailImdbSeason = other.season;
      out.tailImdbEpisode = other.episode;
    } else if (typeof v.id === 'string' && /^\d+:\d+:\d+$/.test(v.id)) {
      out.id = `tmdb:${v.id}`;
    } else if (tmdbId && typeof v.id === 'string' && v.id.startsWith(`${imdbId}:`) && taken.has(v.id.slice(imdbId.length + 1))) {
      out.id = `tmdb:${tmdbId}:${v.season}:${v.episode}`;
    }
    const n = order.get(key);
    if (n !== undefined) out.absoluteEpisode = n;
    return out;
  });
}

// Cinemeta that has not answered by then counts as not answering (imdbPairs: false); the fetch
// goes on and fills the cache for the next request. A day-old entry is the usual miss, while
// the meta itself is cached for a week.
const DEFAULT_WAIT_MS = 3000;
// The global cache keeps no failure: a title Cinemeta does not know (v3 answers 307, which the
// client takes for an error) would be asked for on every open of its card. Held here for an hour.
const unknown = new LRUCache<string, true>({ max: 5000, ttl: 60 * 60 * 1000 });

function imdbIdOf(meta: any): string | null {
  if (!meta || meta.type !== 'series' || meta._metaProvider !== 'tmdb' || !Array.isArray(meta.videos) || !meta.videos.length) return null;
  return typeof meta.imdb_id === 'string' && /^tt\d+$/.test(meta.imdb_id) ? meta.imdb_id : null;
}

const LATE = Symbol('late');
const hasVideos = (cinemeta: any) => Boolean(cinemeta) && Array.isArray(cinemeta.videos);

/** The IMDb title of each of a series' episodes that has one ("season:episode" -> tt). */
export type TitlesOf = (meta: any, episodes: { season: number; episode: number }[]) => Promise<Map<string, string>>;

/**
 * Where Cinemeta and the tail's titles come from: `v3` for a title's Cinemeta (the series' own and
 * the tail's), `live` for cinemeta-live (without it, never asked), `titlesOf` for the tail (without
 * it, no tail).
 */
export interface CinemetaSources {
  v3: (imdbId: string) => Promise<any>;
  live?: (imdbId: string) => Promise<any>;
  titlesOf?: TitlesOf;
}

/**
 * Pairs in other IMDb titles for the episodes out (dated, not after `now`, not specials) the
 * series' own pairs left out: each title's Cinemeta pairs by date the episodes titlesOf puts in it,
 * when at least one date matches (a title as long, aired years apart, would pair by position).
 * A title Cinemeta does not know is not asked again within the hour, as the series' own.
 */
async function tailPairs(
  meta: any, imdbId: string, pairs: Map<string, Pair>, titlesOf: TitlesOf,
  fetchCinemeta: (imdbId: string) => Promise<any>, now = Date.now(),
): Promise<Map<string, TailPair>> {
  const tail = new Map<string, TailPair>();
  const holes = meta.videos.filter((v: any) => v && isNumber(v.season) && isNumber(v.episode) && v.season > 0
    && !pairs.has(`${v.season}:${v.episode}`) && (dateOf(v.released) ?? Infinity) <= now);
  if (!holes.length) return tail;
  const titles = await titlesOf(meta, holes.map((v: any) => ({ season: v.season, episode: v.episode })));
  const byTitle = new Map<string, any[]>();
  for (const v of holes) {
    const title = titles.get(`${v.season}:${v.episode}`);
    if (title && title !== imdbId && !unknown.has(title)) byTitle.set(title, [...(byTitle.get(title) || []), v]);
  }
  for (const [title, held] of byTitle) {
    const cinemeta = await Promise.resolve().then(() => fetchCinemeta(title)).catch(() => null);
    if (!hasVideos(cinemeta)) { unknown.set(title, true); continue; }
    for (const [key, [season, episode]] of cinemetaPairs(held, cinemeta.videos, true)) tail.set(key, { imdbId: title, season, episode });
  }
  return tail;
}

/**
 * Looks up Cinemeta for the metas that take pairs (series built from TMDB, with an IMDb id) and
 * returns what puts the pairs on: imdbPairs, and the videos renumbered when Cinemeta answered.
 * Cinemeta comes through the addon's global cache (a day), as the series builder asks for it;
 * `live` asks cinemeta-live, for a show v3 leaves with many holes and no more regular seasons
 * than TMDB has. Both answers count only within the one wait; cinemeta-live
 * late is no answer (imdbPairs: false, as v3 late): v3's pairs are the ones in doubt, and the late
 * answer fills the cache for the next. With `titlesOf`, the tail in other titles (tailPairs) is
 * looked up within the same wait, once v3 has paired something; late, the tail stays unpaired
 * and the meta gets imdbTail: "late".
 * cinemeta-live is then weighed against v3's pairs and the tail's together (preferLive), and taken
 * whole.
 */
export async function lookUpCinemetaPairs(
  metas: any[],
  { v3, live: fetchLive, titlesOf }: CinemetaSources,
  waitMs = envWait(),
): Promise<(metas: any[]) => any[]> {
  const found = new Map<string, { cinemeta: any; tail?: Map<string, TailPair>; tailLate?: boolean }>();
  await Promise.all([...new Set(metas.map(imdbIdOf).filter((id): id is string => id !== null))].map(async (imdbId) => {
    if (unknown.has(imdbId)) {
      found.set(imdbId, { cinemeta: null });
      return;
    }
    // A late answer still counts for the next request: a failure is remembered when it comes.
    const asked = Promise.resolve().then(() => v3(imdbId)).then(
      (cinemeta) => { if (!hasVideos(cinemeta)) unknown.set(imdbId, true); return cinemeta; },
      () => { unknown.set(imdbId, true); return null; },
    );
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(resolve, waitMs, LATE); });
    try {
      let cinemeta = await Promise.race([asked, late]);
      const meta = metas.find((item) => imdbIdOf(item) === imdbId);
      const videos = meta.videos;
      const pairs = cinemeta !== LATE && hasVideos(cinemeta) ? cinemetaPairs(videos, cinemeta.videos) : null;
      const v3Videos = pairs ? cinemeta.videos : [];
      // Asked at once, so that the tail does not eat its wait. A failure here leaves v3's pairs;
      // nothing is remembered, v3 knows the title.
      const live = pairs && fetchLive && preferLive(videos, v3Videos, pairs)
        ? Promise.race([Promise.resolve().then(() => fetchLive(imdbId)).catch(() => null), late])
        : null;
      let tail: Map<string, TailPair> | undefined;
      let tailLate = false;
      if (pairs?.size && titlesOf) {
        const got = await Promise.race([tailPairs(meta, imdbId, pairs, titlesOf, v3).catch((e) => {
          console.warn('[cinemeta] tail lookup failed for', imdbId, e?.message);
          return null;
        }), late]);
        if (got === LATE) tailLate = true;
        else if (got?.size) tail = got;
      }
      const all = tail ? new Map([...pairs!, ...[...tail].map(([key, t]): [string, Pair] => [key, [t.season, t.episode]])]) : pairs;
      if (live && preferLive(videos, v3Videos, all!)) {
        const answer = await live;
        if (answer === LATE) cinemeta = LATE;
        else if (hasVideos(answer) && preferLive(videos, v3Videos, all!, answer.videos)) {
          console.log(`[cinemeta] pairs from cinemeta-live for ${imdbId}: ${cinemetaPairs(videos, answer.videos).size} over ${all!.size}`);
          cinemeta = answer;
          tail = undefined;
          tailLate = false;
        }
      }
      found.set(imdbId, cinemeta === LATE ? { cinemeta: null } : { cinemeta, tail, tailLate });
      if (tail) console.log(`[cinemeta] pairs in ${[...new Set([...tail.values()].map((t) => t.imdbId))].join(', ')} for ${tail.size} episodes of ${imdbId}`);
    } finally {
      clearTimeout(timer);
    }
  }));
  return (list) => list.map((meta) => {
    const imdbId = imdbIdOf(meta);
    if (!imdbId || !found.has(imdbId)) return meta;
    const { cinemeta, tail, tailLate } = found.get(imdbId)!;
    if (!hasVideos(cinemeta)) return { ...meta, imdbPairs: false };
    const tmdbId = typeof meta._tmdbId === 'string' && /^\d+$/.test(meta._tmdbId) ? meta._tmdbId : null;
    const videos = pairVideos(meta.videos, cinemeta.videos, imdbId, tmdbId, tail);
    // Melange numbers a show by its pairs alone when imdbPairs is true, leaving out an episode
    // without one: with no pair at all it would show no episodes, so that counts as no answer.
    // A tail is only looked up next to pairs of the series' own, so it never makes this true.
    const imdbPairs = videos.some((v) => v?.imdbSeason !== undefined);
    // 'late' means the tail was not checked in time, not that there is one: an anime whose
    // unpaired episodes sit in its own title (a fresh episode Cinemeta has not reached yet) gets it
    // too. A client only re-reads such a meta sooner (a minute rather than an hour).
    return tailLate && imdbPairs ? { ...meta, imdbPairs, imdbTail: 'late', videos } : { ...meta, imdbPairs, videos };
  });
}

function envWait(): number {
  const n = Number.parseInt(process.env.CINEMETA_PAIRS_WAIT_MS || '', 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_WAIT_MS;
}
