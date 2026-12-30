import consola from 'consola';

/**
 * Melange: the biography on a person's page begins with the first paragraph of the Russian Wikipedia, TMDB's Russian
 * text after it, less the sentences it begins with that say nothing new (the owner's decisions of 30.12.2026). TMDB's
 * text is often a story with no word of who the person is, or there is none. The paragraph comes from the suggest
 * service by the id of Wikidata (GET /wikipedia/<Q...>.json -> {text}, "" when there is no article), which shows it in
 * the search too and keeps it for a day. No answer: TMDB's text alone, and the next request asks again. Off without
 * SUGGEST_URL.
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

// A Latin «c» in a Russian word is a slip of TMDB's editors («Cоветский»).
const words = (text: string): string[] =>
  text.normalize('NFC').toLowerCase().replace(/ё/g, 'е').replace(/[\u0300\u0301]/g, '').replace(/c(?=[а-я])/g, 'с').match(/[\p{L}\p{N}]+/gu) || [];

// The days of a life, which the page shows apart; suggest takes them out of the paragraph, so they would pass for news.
// Not with another name among them.
const LIFETIME = /\((?![^()]*(?:урожд|наст|псевд|фамил|имя|;))(?=[^()]*(?:\d{4}\s*[-–—]|(?<!\p{L})род\.|\d{1,2}\s+(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)))[^()]*\)/giu;
// Not after an initial («А. С. Пушкин») or «им.».
const SENTENCE = /^.*?(?:[\p{L}\p{N}»")]{3}[.!?…][»")]?(?=\s+[«"„]?\p{Lu}|\s*(?:\n|$))|(?=\n|$))/u;

/** Does the sentence say only what the paragraph has: its words are all there, the years too. A day is no news. */
function isRepeat(sentence: string, said: Set<string>): boolean {
  if (sentence.includes(':')) return false; // the title of a section
  const bare = sentence.replace(LIFETIME, '');
  if ((bare.match(/\(/g) || []).length !== (bare.match(/\)/g) || []).length) return false; // cut inside brackets
  const own = words(bare).filter((word) => !/^(?:\d{1,2}|год|года)$/.test(word));
  return own.length > 0 && own.every((word) => said.has(word));
}

/** TMDB's text without the sentences at its start the paragraph has said already. */
export function withoutRepeat(text: string, paragraph: string): string {
  const said = new Set(words(paragraph));
  // Anyone edits TMDB's texts: no line end but \n (a dot takes no other), no long runs of spaces for the patterns.
  let rest = text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[^\S\n]+/g, ' ').trim();
  while (rest) {
    const sentence = SENTENCE.exec(rest)![0];
    if (!isRepeat(sentence, said)) break;
    const next = rest.slice(sentence.length).trimStart();
    if (next.startsWith('(')) break; // «Имя» and on the next line «(Другое Имя)»: one without the other is a riddle
    rest = next;
  }
  return rest;
}

/** description and descriptionLang of the page. */
export function biography(person: any, paragraph: string): { description?: string; descriptionLang?: string } {
  if (!paragraph) return { description: person.biography || undefined, descriptionLang: person.biography ? person.biographyLang : undefined };
  const own = person.biographyLang ? '' : withoutRepeat(person.biography || '', paragraph); // English is no use after a Russian paragraph
  return { description: own ? `${paragraph}\n\n${own}` : paragraph, descriptionLang: undefined };
}
