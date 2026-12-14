/**
 * kitsu-imdb's IMDb title of an anime's TMDB episodes, for the tail of cinemetaPairs. The one place
 * the pairs reach into the addon's anime mapping (id-mapper, animeEpisodeIds).
 */

import type { TitlesOf } from './cinemetaPairs';

/**
 * kitsu-imdb's title (TheBeastLT's imdb_mapping in id-mapper) of an anime's TMDB episodes, through
 * the Kitsu entry each falls in. Nothing for a series that is no anime, nor for an episode past the
 * last Kitsu entry (strict: id-mapper would put it in that entry otherwise). One episode at a time:
 * the first fills the caches (Kitsu, TMDB seasons) the rest read.
 */
export function kitsuImdbTitles(config: any): TitlesOf {
  return async (meta, episodes) => {
    const titles = new Map<string, string>();
    const anime = require('./animeEpisodeIds');
    const tmdbId = anime.positive(meta?._tmdbId);
    if (!tmdbId || !anime.mayBeAnime(meta)) return titles;
    const mapper = require('./id-mapper');
    for (const { season, episode } of episodes) {
      const kitsu = await mapper.resolveKitsuEpisodeFromTmdb(tmdbId, season, episode, config, true).catch(() => null);
      const imdbId = kitsu ? mapper.getKitsuToImdbMapping(kitsu.kitsuId)?.imdb_id : null;
      if (typeof imdbId === 'string' && /^tt\d+$/.test(imdbId)) titles.set(`${season}:${episode}`, imdbId);
    }
    return titles;
  };
}
