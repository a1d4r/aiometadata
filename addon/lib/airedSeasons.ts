// Melange: the number of a series' seasons on every tile (app_extras.seasons), as its own card counts them
// from the meta's videos: regular seasons (not season 0) with an episode out. Tiles carry no videos, so
// it is counted from TMDB's list of seasons, which the series builder and search hydration have anyway.
// Cached with the card (the extras component) and the catalog pages (projectAppExtrasForCatalogCache).

/**
 * Regular seasons out by `now` of a TMDB tv details answer: a season with episodes that aired by today
 * (its air_date, UTC), comes no later than the season of the last episode out, or is undated before a
 * season that aired. TMDB leaves seasons undated whose episodes are dated (One Piece S22-S23), and the
 * meta dates undated episodes before one out (releasedEpisodes.ts: Outcast S5, S7, S8, while TMDB's last
 * episode out is in S6). Announced seasons are not counted (number_of_seasons counts them).
 */
export function airedSeasonCount(series: any, now: number = Date.now()): number {
  const today = new Date(now).toISOString().slice(0, 10);
  const last = Number(series?.last_episode_to_air?.season_number) || 0;
  const seasons = (Array.isArray(series?.seasons) ? series.seasons : [])
    .map((season: any) => ({ number: Number(season?.season_number), episodes: Number(season?.episode_count), date: typeof season?.air_date === 'string' ? season.air_date.slice(0, 10) : '' }))
    .filter((season: any) => season.number > 0 && season.episodes > 0);
  // The latest season that aired by its date: an undated season before it is out too.
  const latestDated = Math.max(0, ...seasons.filter((season: any) => season.date && season.date <= today).map((season: any) => season.number));
  return seasons.filter((season: any) => (season.date && season.date <= today) || season.number <= last || (!season.date && season.number < latestDated)).length;
}

/**
 * When the next season starts, as an ISO date, or null: the earliest season to come by its air_date, or TMDB's
 * next episode when it is the first of its season. A meta built without videos (a tile) lapses then
 * (metaAirWindow.ts, meta.__nextSeasonAt), so the count on its tiles moves with the card's.
 */
export function nextSeasonAt(series: any, now: number = Date.now()): string | null {
  const today = new Date(now).toISOString().slice(0, 10);
  const dates = (Array.isArray(series?.seasons) ? series.seasons : [])
    .filter((season: any) => Number(season?.season_number) > 0)
    .map((season: any) => season?.air_date);
  const next = series?.next_episode_to_air;
  if (next && Number(next.episode_number) === 1) dates.push(next.air_date);
  const future = dates
    .filter((date: unknown): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date))
    .map((date: string) => date.slice(0, 10))
    .filter((date: string) => date > today)
    .sort();
  return future.length ? `${future[0]}T00:00:00.000Z` : null;
}

/**
 * A card of a TMDB series cached before the field: rebuilt once, as a cache miss, so that its tiles
 * get the field without the caches cleared. Only TMDB-built series have it.
 */
export function lacksSeasonCount(meta: any): boolean {
  return meta?.type === 'series' && meta?._metaProvider === 'tmdb' && typeof meta?.app_extras?.seasons !== 'number';
}
