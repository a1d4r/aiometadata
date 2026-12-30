// https://docs.aiostreams.viren070.me/reference/addon-protocol/people/
import { envInt } from '../utils/envNumber';

const PERSON_ID = /^(tmdb|tvdb):(\d+)$/;

const day = (value: string | null | undefined): string | undefined => {
  const match = String(value ?? '').match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : undefined;
};

const CREDIT_FIELDS = ['id', 'type', 'name', 'poster', 'background', 'description', 'releaseInfo', 'released', 'year', 'imdbRating', 'role', 'personTypes', 'episodes'];

const creditsLimit = (): number => envInt('PERSON_CREDITS_LIMIT', 100, 1);

// A long-running show the person dropped into once outvotes their own work.
const isGuestSpot = (meta: any): boolean => meta.type === 'series' && meta._episodes > 0 && meta._episodes <= 2;

/** Guest spots on shows last, the rest by TMDB votes; then cut, so the cut keeps the main work. */
export function rankTmdbCredits(credits: any[]): any[] {
  return [...credits]
    .sort((a, b) => Number(isGuestSpot(a)) - Number(isGuestSpot(b)) || (b._votes || 0) - (a._votes || 0))
    .slice(0, creditsLimit());
}

// A character comes first, then what they did behind the camera, the director's chair before a producer credit.
const JOB_ORDER = ['Director', 'Creator', 'Writer'];
const roleRank = (role: any): number => {
  if (role.credit === 'cast') return 0;
  const ranks = (role.kinds || []).map((kind: string) => (JOB_ORDER.includes(kind) ? JOB_ORDER.indexOf(kind) : JOB_ORDER.length));
  return 1 + Math.min(JOB_ORDER.length, ...ranks);
};

/** What the person was on the title: up to two characters or jobs, characters first. */
export function creditRole(meta: any): string | undefined {
  const roles: any[] = Array.isArray(meta._roles) ? meta._roles : [];
  const text = [...roles].sort((a, b) => roleRank(a) - roleRank(b)).slice(0, 2).map((r) => r.text).join(', ');
  return text || undefined;
}

// Jellyfin counts every acting credit as GuestStar too; to a client it would read as a guest spot.
const personTypes = (meta: any): string[] | undefined =>
  Array.isArray(meta._personTypes) ? meta._personTypes.filter((kind: string) => kind !== 'GuestStar') : undefined;

// What the person was on the title, from the credit row (the card built from it keeps its own fields).
const creditFields = (credit: any) => ({ role: creditRole(credit), personTypes: personTypes(credit), episodes: credit._episodes });

async function rankedCredits(config: any, person: any): Promise<any[]> {
  const { personCredits } = require('./jellyfin/people');
  const credits: any[] = (await personCredits(config, person)).filter((meta: any) => meta._personTypes?.length);
  return person.source === 'tmdb' ? rankTmdbCredits(credits) : credits;
}

export async function personMeta(config: any, id: string): Promise<any | null> {
  const match = id.match(PERSON_ID);
  if (!match) return null;
  const { personById } = require('./jellyfin/people');
  const person = await personById(config, match[1], Number(match[2]));
  if (!person) return null;

  const { wikipediaParagraph, biography } = require('./personBio');
  const paragraph = wikipediaParagraph(config, person);
  const credits = await rankedCredits(config, person);
  const { creditCards } = require('./titleCards');
  const { withImdbRatingOnly } = require('./imdbRatingOnly');
  const cards: any[] = (await withImdbRatingOnly(await creditCards(config, credits))).map((meta: any) => ({ ...meta, ...creditFields(meta) }));

  return {
    id,
    type: 'person',
    name: person.name,
    ...biography(person, await paragraph()),
    knownFor: person.knownFor || undefined,
    poster: person.photo || undefined,
    birthday: day(person.birthday),
    deathday: day(person.deathday),
    birthPlace: person.birthplace || undefined,
    ids: {
      [match[1]]: match[2],
      [person.source]: String(person.id),
      ...(person.imdbId ? { imdb: person.imdbId } : {}),
    },
    credits: cards.map((meta) => Object.fromEntries(CREDIT_FIELDS.filter((field) => meta[field]).map((field) => [field, meta[field]]))),
  };
}

// Melange: a person's movies or series as full metas, a page at a time, in the order of meta/person's credits.
export const PERSON_CATALOG_ID = 'aiom.person';
export const PERSON_PAGE_SIZE = 20;

/**
 * The credits of one kind from `skip`, `PERSON_PAGE_SIZE` at most, each the title's meta as a
 * tmdb.collection tile, plus role, personTypes and episodes. One tile per credit, in order: one whose
 * meta does not build goes out as a light card. Not tmdb:<id>, or no such person: null.
 */
export async function personCatalogMetas(userUUID: string, config: any, type: string, personId: string, skip: number): Promise<any[] | null> {
  const match = personId.match(PERSON_ID);
  if (!match || match[1] !== 'tmdb' || (type !== 'movie' && type !== 'series')) return null;
  const { personById } = require('./jellyfin/people');
  const person = await personById(config, 'tmdb', Number(match[2]));
  if (!person) return null;
  const credits = (await rankedCredits(config, person))
    .filter((meta: any) => (meta.type === 'movie' ? 'movie' : 'series') === type)
    .slice(skip, skip + PERSON_PAGE_SIZE);
  const { titleCards } = require('./titleCards');
  const { projectMetaForCatalogCache } = require('./getCache');
  const built: any[] = await titleCards(config, userUUID, credits, true);
  return built.map((meta, i) => ({ ...projectMetaForCatalogCache(meta), ...creditFields(credits[i]) }));
}
