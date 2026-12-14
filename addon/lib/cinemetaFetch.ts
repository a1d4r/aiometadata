/**
 * Cinemeta's meta of a title, as imdb.getMetaFromImdb asks for it.
 *
 * A series is asked of v3-cinemeta without following redirects. When v3 answers itself, its answer
 * is taken: it has the TVDB layout (anime split into seasons) the episode pairs rely on, and
 * Cloudflare keeps it 3 hours. cinemeta-live serves anime as a copy of TMDB's layout (tvdb_id null),
 * which pairs every episode with itself (Монолог фармацевта, tt26743760, 10.12.2026).
 *
 * For some shows v3 redirects to cinemeta-live, whose answers Cloudflare keeps at each edge for
 * 14 days: an old copy hid new seasons for two weeks (Изгой, tt27301485, 30.11.2026). Those go to
 * cinemeta-live with the UTC day in the query, a key no edge holds yet, so at most one request a
 * day per show reaches the origin, as the global cache keeps the answer a day.
 *
 * Any other v3 failure tries the same cinemeta-live key: without Cinemeta the series builder bakes
 * fallback ids into the meta cache for a week. A 404 is Cinemeta not knowing the title and ends
 * there. A movie stays on v3 only, redirects followed.
 *
 * The same cinemeta-live key is also asked for on its own (fetchCinemetaLive): when v3's TVDB layout
 * leaves many of TMDB's episodes without a pair, the episode pairs take cinemeta-live's (TMDB's)
 * layout if it leaves fewer of TMDB's episodes within v3's dates without a pair (cinemetaPairs.ts,
 * preferLive).
 */

type Get = (url: string, options?: { maxRedirects?: number }) => Promise<any>;

const V3 = 'https://v3-cinemeta.strem.io/meta';
const LIVE = 'https://cinemeta-live.strem.io/meta';

export async function fetchCinemeta(type: string, imdbId: string, get: Get, now = new Date()): Promise<any> {
  const v3 = `${V3}/${type}/${imdbId}.json`;
  if (type !== 'series') return get(v3);
  try {
    return await get(v3, { maxRedirects: 0 });
  } catch (error: any) {
    const status = error?.response?.status;
    if (status === 404) throw error;
    if (!(status >= 300 && status < 400)) {
      console.warn(`[cinemeta] v3 failed for ${imdbId} (${error?.message}); trying cinemeta-live`);
    }
    return fetchCinemetaLive(imdbId, get, now);
  }
}

/** A series from cinemeta-live, under the UTC day's key. */
export function fetchCinemetaLive(imdbId: string, get: Get, now = new Date()): Promise<any> {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  return get(`${LIVE}/series/${imdbId}.json?d=${day}`);
}
