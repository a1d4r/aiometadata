/**
 * Cinemeta's meta of a title, as imdb.getMetaFromImdb asks for it, past Cloudflare's edge cache
 * for a series.
 *
 * v3-cinemeta redirects to cinemeta-live, whose answers Cloudflare keeps at each edge for 14 days
 * (max-age=1209600, a running show's): an edge holding an old copy hides new episodes and seasons
 * for up to two weeks, though the addon's global cache asks again every day (Изгой, tt27301485:
 * 3 seasons of 8 at the Stockholm edge on 30.11.2026). A series goes straight to cinemeta-live
 * with the UTC day in the query, a key no edge holds yet: at most one request a day per show
 * reaches Cinemeta's origin, as the global cache keeps the answer a day.
 *
 * A new key has no stale copy to stand in for a failing origin (stale-if-error), so any failure
 * but a 404 falls back to v3 through the edge, as before: without Cinemeta the series builder
 * bakes fallback ids into the meta cache for a week. A 404 is Cinemeta not knowing the title
 * (it ends there after redirects through v3 as well). A movie's meta barely changes and stays
 * on v3 only.
 */

type Get = (url: string) => Promise<any>;

const V3 = 'https://v3-cinemeta.strem.io/meta';
const LIVE = 'https://cinemeta-live.strem.io/meta';

export async function fetchCinemeta(type: string, imdbId: string, get: Get, now = new Date()): Promise<any> {
  const v3 = `${V3}/${type}/${imdbId}.json`;
  if (type !== 'series') return get(v3);
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  try {
    return await get(`${LIVE}/series/${imdbId}.json?d=${day}`);
  } catch (error: any) {
    if (error?.response?.status === 404) throw error;
    console.warn(`[cinemeta] cinemeta-live failed for ${imdbId} (${error?.message}); trying v3`);
    return get(v3);
  }
}
