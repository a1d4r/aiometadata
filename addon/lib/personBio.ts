import consola from 'consola';

/**
 * Melange: the biography on a person's page begins with the first paragraph of the Russian Wikipedia, TMDB's Russian
 * text after it as it is (the owner's decision of 30.12.2026). TMDB's text is often a story with no word of who the
 * person is, or there is none. The paragraph comes from the suggest service by the id of Wikidata (GET
 * /wikipedia/<Q...>.json -> {text}, "" when there is no article), which shows it in the search too and keeps it for a
 * day. No answer: TMDB's text alone, and the next request asks again. Off without SUGGEST_URL.
 */

const logger = consola.withTag('Person Bio');

const TIMEOUT_MS = 3000;
/** The page waits for the paragraph as long as its credits take, and this long at least. */
const WAIT_MS = 700;
const QID = /^Q[1-9][0-9]{0,11}$/;

/** Asks for the paragraph at once; the function it gives waits for it. Never throws. */
export function wikipediaParagraph(config: any, person: any): () => Promise<string> {
  const url = String(process.env.SUGGEST_URL || '').trim().replace(/\/+$/, '');
  if (!url || !/^ru(-|$)/i.test(config?.language || '') || !QID.test(person.wikidataId || '')) return async () => '';
  const by = Date.now() + WAIT_MS;
  const asked = fetch(`${url}/wikipedia/${person.wikidataId}.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    .then(async (response) => {
      if (!response.ok) throw new Error(`status ${response.status}`);
      const { text } = (await response.json()) as any;
      return typeof text === 'string' ? text : '';
    })
    .catch((error) => {
      logger.debug(`No paragraph of Wikipedia for ${person.wikidataId}: ${error?.message || error}`);
      return '';
    });
  return async () => {
    let timer: any;
    const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(''), Math.max(0, by - Date.now())); });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** description and descriptionLang of the page. */
export function biography(person: any, paragraph: string): { description?: string; descriptionLang?: string } {
  if (!paragraph) return { description: person.biography || undefined, descriptionLang: person.biography ? person.biographyLang : undefined };
  const own = person.biographyLang ? '' : person.biography; // English is no use after a Russian paragraph
  return { description: own ? `${paragraph}\n\n${own}` : paragraph, descriptionLang: undefined };
}
