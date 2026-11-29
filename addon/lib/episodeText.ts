/**
 * Episodes of a TMDB series that have no name or overview in the language asked for. TMDB
 * answers such an episode with a placeholder name ("Эпизод 57", "Episode 57") and an empty
 * overview until somebody translates it, which for a weekly show takes days.
 *
 * Two things follow. The name and the overview are taken, each on its own, from the English
 * reply of the same seasons. And while the latest aired episode still waits for its
 * translation, the meta is cached for a day at most, so the translation shows within a day
 * of TMDB having it instead of after the next episode airs.
 */

export const ENGLISH = 'en-US';

/** The longest a meta whose latest aired episode has no text in its language stays cached. */
export const EPISODE_TEXT_RECHECK_SECONDS = 24 * 60 * 60;

/** TMDB's placeholder for an episode nobody named, in Russian and in English. */
const PLACEHOLDER_NAME = /^(?:Эпизод|Episode) \d+$/i;

function textOf(value: any): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The episode's name, or '' when it has none or only the placeholder. */
export function episodeName(episode: any): string {
  const name = textOf(episode?.name);
  return PLACEHOLDER_NAME.test(name) ? '' : name;
}

function lacksText(episode: any): boolean {
  return !episodeName(episode) || !textOf(episode?.overview);
}

function episodesOf(season: any): any[] {
  return Array.isArray(season?.episodes) ? season.episodes : [];
}

/** Numbers of the seasons that have an episode without a name or an overview. */
export function seasonsLackingText(seasons: any[]): number[] {
  return seasons
    .filter(season => Number.isInteger(season?.season_number) && episodesOf(season).some(lacksText))
    .map(season => season.season_number);
}

/**
 * The seasons with the missing names and overviews taken from `english`, the same seasons in
 * English. A text the season already has is never replaced, and neither argument is changed.
 */
export function withEnglishText(seasons: any[], english: any[]): any[] {
  const byNumber = new Map<string, any>();
  for (const season of english) {
    for (const episode of episodesOf(season)) {
      byNumber.set(`${episode?.season_number}:${episode?.episode_number}`, episode);
    }
  }
  return seasons.map(season => {
    if (!episodesOf(season).some(lacksText)) return season;
    return {
      ...season,
      episodes: season.episodes.map((episode: any) => {
        const other = byNumber.get(`${episode?.season_number}:${episode?.episode_number}`);
        if (!other || !lacksText(episode)) return episode;
        return {
          ...episode,
          name: episodeName(episode) || episodeName(other) || episode.name,
          overview: textOf(episode.overview) || textOf(other.overview) || episode.overview,
        };
      }),
    };
  });
}

/**
 * Whether the latest aired episode has no name or no overview. `airedAt` gives the time an
 * episode aired in ms, or null when it has not aired. Episodes aired at the same moment all
 * count as the latest; specials (season 0) do not count, they are often left untranslated
 * for good.
 */
export function latestAiredLacksText(seasons: any[], airedAt: (episode: any) => number | null): boolean {
  let latest = -Infinity;
  let lacking = false;
  for (const season of seasons) {
    if (!(season?.season_number > 0)) continue;
    for (const episode of episodesOf(season)) {
      const at = airedAt(episode);
      if (at === null || at < latest) continue;
      if (at > latest) {
        latest = at;
        lacking = false;
      }
      lacking = lacking || lacksText(episode);
    }
  }
  return lacking;
}
