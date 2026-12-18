import { hasAgeRatingCap } from '../utils/ageRating';
import { mapWithConcurrency } from '../utils/concurrency';
import { envInt } from '../utils/envNumber';

type Kind = 'movie' | 'series';

const ART = [['poster', 'poster'], ['background', 'background'], ['logo', 'logo'], ['landscapePoster', 'landscapePosterUrl']] as const;

const host = (): string => {
  const name = String(process.env.HOST_NAME || '');
  return name.startsWith('http') ? name : `https://${name}`;
};

const withMetaArt = (config: any, kind: Kind): any => ({
  ...config,
  artProviders: { ...(config.artProviders ?? {}), [kind]: { poster: 'meta', background: 'meta', logo: 'meta' } },
});

export async function previewMeta(config: any, userUUID: string, type: Kind, id: string): Promise<any | null> {
  const { cacheWrapMetaSmart } = require('./getCache');
  const { getMeta } = require('./getMeta');
  const { applyMetaArt } = require('./metaArt');
  const scoped = { ...config, userUUID };
  const language = config?.language || 'en-US';
  // Melange: an IMDb id matched to a TMDB title TMDB has no IMDb id for is built from that title, as in the meta route.
  const builtId = require('./imdbMatch').tmdbIdForMatchedImdb(type, id) ?? id;
  const result = await cacheWrapMetaSmart(
    userUUID,
    builtId,
    () => getMeta(type, language, builtId, scoped, userUUID, false),
    undefined,
    { enableErrorCaching: true, maxRetries: 2, config: scoped },
    type,
    false
  );
  if (!result?.meta) return null;
  const meta = { ...result.meta };
  // Opened by its matched IMDb id: that id, even over a guess the builder made (nameToImdb), as in the meta route.
  if (builtId !== id) Object.assign(meta, { id, imdb_id: id, _imdbId: id });
  applyMetaArt(meta, scoped, type, '');
  return meta;
}

async function localizedText(config: any, row: any, kind: Kind, tmdbId: any): Promise<{ name: string; description: string } | null> {
  const language = config?.language || 'en-US';
  if (row._artSource !== 'simkl' || !tmdbId || language.split('-')[0] === 'en') return null;
  const { fetchTmdbDetails, tmdbLocalizedText } = require('./getMeta');
  const data = await fetchTmdbDetails(kind, tmdbId, language, config).catch(() => null);
  return data ? tmdbLocalizedText(data, kind, language) : null;
}

async function titleCard(config: any, row: any, kind: Kind): Promise<any> {
  const { canonicalIds } = require('./jellyfin/canonicalIds');
  const { resolveArtworkForProfile } = require('./getMeta');
  const { applyMetaArt } = require('./metaArt');
  const ids = await canonicalIds({ imdb: row._imdbId, tmdb: row._tmdbId, tvdb: row._tvdbId }, kind, config);
  const request = {
    type: kind,
    ids: { imdbId: ids.imdb, tmdbId: ids.tmdb, tvdbId: ids.tvdb },
    metaProvider: row._artSource,
    providerArt: { poster: row.poster, background: row.background, logo: null, landscape: row.landscapePoster, originalLanguage: row._originalLanguage },
  };
  const [art, text] = await Promise.all([resolveArtworkForProfile(request, config), localizedText(config, row, kind, ids.tmdb)]);
  const missing = ART.filter(([, field]) => !art[field]).map(([name]) => name);
  if (missing.length) {
    const fallback = await resolveArtworkForProfile({ ...request, wanted: missing }, withMetaArt(config, kind));
    for (const [, field] of ART) art[field] = art[field] || fallback[field];
  }
  const card = {
    ...row,
    ...(text?.name ? { name: text.name } : {}),
    ...(text?.description ? { description: text.description } : {}),
    id: ids.imdb || row.id,
    poster: art.poster || row.poster || `${host()}/missing_poster.png`,
    background: art.background || row.background,
    landscapePoster: art.landscapePosterUrl || row.landscapePoster,
    ...(art.logo ? { logo: art.logo } : {}),
    ...(ids.imdb ? { _imdbId: ids.imdb } : {}),
    ...(ids.tmdb ? { _tmdbId: String(ids.tmdb) } : {}),
    ...(ids.tvdb ? { _tvdbId: String(ids.tvdb) } : {}),
  };
  applyMetaArt(card, config, kind, '');
  return card;
}

// `full`: every card is the title's meta (Melange: the similar row, so its tiles carry what a collection's do).
export async function titleCards(config: any, userUUID: string, rows: any[], full = hasAgeRatingCap(config)): Promise<any[]> {
  const { isAnimeTitle } = require('./jellyfin/canonicalIds');
  const scoped = { ...config, userUUID };
  return mapWithConcurrency(rows, envInt('TITLE_CARD_CONCURRENCY', 8, 1), async (row: any) => {
    const kind: Kind = row.type === 'movie' ? 'movie' : 'series';
    const anime = isAnimeTitle(String(row.id), kind);
    if (full || anime) {
      const meta = await previewMeta(config, userUUID, kind, String(row.id)).catch(() => null);
      if (anime) return meta ?? row;
      // A meta without a backdrop (a film Simkl calls a series gets TVDB's bare series meta) takes the light card's.
      if (meta?.background) return meta;
      if (meta) {
        const card = await titleCard(scoped, row, kind).catch(() => null);
        // Not Simkl's art on wsrv.nl: Caddy does not pass it.
        const ok = (url: any) => (url && !String(url).includes('wsrv.nl') ? url : null);
        return { ...meta, background: ok(card?.background), landscapePoster: meta.landscapePoster || ok(card?.landscapePoster) };
      }
    }
    return titleCard(scoped, row, kind).catch(() => row);
  });
}

async function profilePoster(config: any, row: any, kind: Kind, ids: Record<string, any>): Promise<string | null> {
  const { resolveArtworkForProfile } = require('./getMeta');
  const art = await resolveArtworkForProfile({
    type: kind,
    ids: { imdbId: ids.imdb, tmdbId: ids.tmdb, tvdbId: ids.tvdb },
    metaProvider: row._artSource,
    providerArt: { poster: row.poster, background: null, logo: null, landscape: null, originalLanguage: row._originalLanguage },
    wanted: ['poster'],
  }, config);
  return art.poster;
}

export async function creditCards(config: any, rows: any[]): Promise<any[]> {
  const { canonicalIds } = require('./jellyfin/canonicalIds');
  const { applyMetaArt } = require('./metaArt');
  return mapWithConcurrency(rows, envInt('TITLE_CARD_CONCURRENCY', 8, 1), async (row: any) => {
    const kind: Kind = row.type === 'movie' ? 'movie' : 'series';
    try {
      const ids = await canonicalIds({ imdb: row._imdbId, tmdb: row._tmdbId, tvdb: row._tvdbId }, kind, config);
      const card = {
        ...row,
        id: ids.imdb || row.id,
        ...(ids.imdb ? { _imdbId: ids.imdb } : {}),
        ...(ids.tmdb ? { _tmdbId: String(ids.tmdb) } : {}),
        ...(ids.tvdb ? { _tvdbId: String(ids.tvdb) } : {}),
      };
      applyMetaArt(card, config, kind, '');
      if (card.poster === row.poster) card.poster = (await profilePoster(config, row, kind, ids)) || row.poster;
      return card;
    } catch {
      return row;
    }
  });
}
