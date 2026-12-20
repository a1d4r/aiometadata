// Melange: whether getTmdb.ts runs its IMDb scraper (Strategy 2: www.imdb.com/find for a TMDB title without
// imdb_id). IMDB_SCRAPE=0 turns it off and leaves config.tmdb.scrapeImdb alone: that flag is part of the meta
// cache keys (getCache.ts getMetaCacheContext -> providerOptions, the cold store's too), so flipping it in the
// config would turn every movie and series card cold at once. IMDb answers the scraper with an AWS WAF
// challenge (202, empty body): 76 of 76 asks in 12 h on 20.12.2026, ~370 ms each on a tile's way
// (melange-vps reports/search-latency-2026-12-20.md, reports/imdb-scraper-2026-12-20.md).
export function scrapesImdb(config: any, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(config?.tmdb?.scrapeImdb) && String(env.IMDB_SCRAPE ?? '').trim() !== '0';
}
