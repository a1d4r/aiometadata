/**
 * Dates for a series' episodes that are out though TMDB gives them no date, or a future one.
 *
 * Melange takes an episode without `released`, or with a date to come, for one not out yet, and leaves
 * out a season whose first episode is not out (card_meta.php, mel_cm_eps / mel_cm_out). TMDB leaves
 * many Russian shows undated: «Изгой» (tt27301485) had S5, S7, S8 without dates and S6 weekly from
 * 30.11.2026, while all 32 episodes were out; «Лунтик» dates only the first and last of a season.
 * The owner's rules of 30.11.2026 (dune-plugins knowledge/melange/research/undated-seasons-2026-11-30.md),
 * approximate dates both:
 *   (a) between: an undated episode with one out after it (in any later season too: «След» has ~23
 *       seasons without a single date between dated ones) takes the date of the dated episode before it
 *       (as Cinemeta's stand-ins do), else of that one after it; an undated tail is left alone
 *       (airedSeasons.ts counts the seasons of a tile by the same rule: change both together);
 *   (b) Alloha: an episode still undated or dated to come, whose number Alloha has in that season
 *       (kp service, /titles `episodes`, kpData.storedEpisodes), takes the date of Alloha's row
 *       (the earlier of the two). The kp service checks the year and the class.
 * Specials (season 0) stay as they are. Runs on the way out, after the Cinemeta pairs: they match
 * episodes by TMDB's own dates. Nothing here is cached.
 */

import type { KpEpisodes } from './kpData';

function timeOf(value: unknown): number | null {
  const t = value instanceof Date ? value.getTime() : typeof value === 'string' && value ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : null;
}

function isIndex(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0;
}

/**
 * A copy of the meta with the dates (videos copied where changed), or the meta itself with nothing to change.
 * `alloha`: the series' episodes out by Alloha (kpData.storedEpisodes, checked there), or null.
 */
export function withReleasedEpisodes(meta: any, alloha: KpEpisodes | null, now: number = Date.now()): any {
  if (!meta || typeof meta !== 'object' || meta.type !== 'series' || !Array.isArray(meta.videos)) return meta;
  const out = meta;

  const order = out.videos
    .map((v: any, at: number) => ({ v, at }))
    .filter(({ v }: any) => v && typeof v === 'object' && isIndex(v.season) && Number.isInteger(v.episode) && v.episode >= 0)
    .sort((x: any, y: any) => x.v.season - y.v.season || x.v.episode - y.v.episode);
  const times: (number | null)[] = order.map(({ v }: any) => timeOf(v.released));
  const dated: (number | null)[] = times.slice();

  // (a) Between: the next episode out after each place.
  const nextOut: number[] = new Array(order.length).fill(-1);
  for (let k = order.length - 2; k >= 0; k--) {
    const after = times[k + 1];
    nextOut[k] = after !== null && after <= now ? k + 1 : nextOut[k + 1];
  }
  let before: number | null = null;
  order.forEach((_: any, k: number) => {
    if (times[k] !== null) {
      before = times[k];
      return;
    }
    const n = nextOut[k];
    if (n < 0) return;
    const later = times[n] as number;
    dated[k] = before !== null && before < later ? before : later;
  });

  // (b) Alloha.
  const at = timeOf(alloha?.released);
  if (alloha && at !== null && at <= now) {
    const seasons = new Map(alloha.seasons);
    order.forEach(({ v }: any, k: number) => {
      const t = dated[k];
      if (t !== null && t <= now) return;
      if (v.episode >= 1 && v.episode <= (seasons.get(v.season) ?? 0)) dated[k] = t !== null ? Math.min(t, at) : at;
    });
  }

  const asDate = out.videos.some((v: any) => v?.released instanceof Date);
  let videos: any[] | null = null;
  order.forEach(({ v, at }: any, k: number) => {
    if (dated[k] === times[k]) return;
    videos ??= out.videos.slice();
    const time = dated[k] as number;
    const next: any = { ...v, released: asDate ? new Date(time) : new Date(time).toISOString() };
    if (Object.prototype.hasOwnProperty.call(v, 'available')) next.available = time <= now;
    videos![at] = next;
  });
  return videos ? { ...out, videos } : out;
}
