// Melange: the fields Melange reads on catalog tiles, added on the way out (after the caches).
// One place for every list of tiles: the catalog route's rows, the similar and the anime franchise rows.

/** IMDb ids matched for TMDB titles without one, Kinopoisk's data, logoLang, Shikimori's Russian anime names, Kinopoisk's Russian names of actors. */
export async function withMelangeTileFields(metas: any[], config: any): Promise<any[]> {
  if (!Array.isArray(metas) || metas.length === 0) return metas;
  // Tiles never wait for the IMDb matches (imdbMatch.ts).
  const matched = await require('./imdbMatch').withImdbIds(metas, config, false);
  // Each waits a little for new titles: side by side, the tiles wait for the slower one only.
  const [withKinopoisk, addLogoInfo, addRussianAnime] = await Promise.all([
    require('./kpData').withKpData(matched),
    require('./tmdbLogoInfo').lookUpTmdbLogoInfo(matched, config),
    require('./shikimori').lookUpShikimori(matched),
  ]);
  // Russian names of actors need the kpId of withKpData (kpCast.ts).
  return require('./kpCast').withRussianCast(addRussianAnime(addLogoInfo(withKinopoisk)));
}
