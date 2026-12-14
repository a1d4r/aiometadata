const { httpGet }: any = require('../utils/httpClient');
const { cacheWrapGlobal }: any = require('./getCache');
const { fetchCinemetaLive }: any = require('./cinemetaFetch');

/**
 * A series from cinemeta-live under the day's key, for the episode pairs (cinemetaPairs.ts): the
 * layout of TMDB where v3 has TVDB's. A key of its own, a day like v3's (imdb.getMetaFromImdb).
 * Kept out of imdb.ts, an upstream file.
 */
export async function getLiveSeriesFromImdb(imdbId: string): Promise<any> {
  if (!imdbId) {
    return undefined;
  }
  return await cacheWrapGlobal(`cinemeta-live-day:series:${imdbId}`, async () => {
    try {
      return (await fetchCinemetaLive(imdbId, httpGet)).data?.meta || undefined;
    } catch (error: any) {
      console.warn(`[cinemeta] cinemeta-live failed for ${imdbId}: ${error.message}`);
      return undefined;
    }
  }, 24 * 60 * 60);
}
