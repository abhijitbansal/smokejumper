// Which admitted address a crawl spends a page of its limit on: each page once (D439), however it is spelled, and one
// language of it (D453).
import { documentUrl, placeOf } from './hash-page';
import { languageOf, spellingsOf } from './page-variants';
import type { Refusals } from './refusal';
import { pageAnswer, samePage, type PageAnswer } from './run-probes';
import type { ProbeCache } from './run-session';

/** What a crawl knows of the pages it has admitted. */
export interface PageBudget {
  maxPages: number;
  /** the addresses that are crawled, as `placeOf` compares them */
  visited: Set<string>;
  /** the links that were probed, admitted or not, as `placeOf` compares them */
  asked: Set<string>;
  /** the visited pages that were kept as requested although they were sent elsewhere */
  kept: Set<string>;
  /** what the documents of two spellings answered, asked once each */
  answers: Map<string, Promise<PageAnswer | null>>;
  /** for each set of language variants, the one that was taken */
  languages: Map<string, string>;
  /** the addresses without the parameter of the variants that were taken, as `placeOf` compares them */
  plains: Set<string>;
  /** the language variants that were not visited, each once */
  variants: Set<string>;
  /** the addresses that were refused only because the limit was reached (`RunSession.refusedByLimit`) */
  overLimit: Set<string>;
}

export const newPageBudget = (maxPages: number, overLimit: Set<string>): PageBudget => ({
  maxPages,
  visited: new Set(),
  asked: new Set(),
  kept: new Set(),
  answers: new Map(),
  languages: new Map(),
  plains: new Set(),
  variants: new Set(),
  overLimit,
});

const isVisited = (budget: PageBudget, address: string): boolean => budget.visited.has(placeOf(address));

/** What the document of `address` answers, asked once in a crawl. */
function answerOf(budget: PageBudget, cache: ProbeCache, address: string): Promise<PageAnswer | null> {
  const url = documentUrl(address);
  let answer = budget.answers.get(url);
  if (answer === undefined) {
    answer = pageAnswer(cache, url);
    budget.answers.set(url, answer);
  }
  return answer;
}

/** Whether two spellings of an address answer with one page. An answer that cannot be read is not the same. */
async function isOnePage(budget: PageBudget, cache: ProbeCache, first: string, second: string): Promise<boolean> {
  const [a, b] = await Promise.all([answerOf(budget, cache, first), answerOf(budget, cache, second)]);
  return a !== null && b !== null && samePage(a, b);
}

/**
 * Whether `address` differs only in its language from an address that is crawled, or that was taken before it; it is then
 * counted as left out.
 */
export function isLanguageVariant(budget: PageBudget, address: string): boolean {
  const language = languageOf(address);
  if (language === undefined) return false;
  const taken = budget.languages.get(language.group);
  if (!isVisited(budget, language.plain) && (taken === undefined || placeOf(taken) === placeOf(address))) return false;
  if (!isVisited(budget, address)) budget.variants.add(address);
  return true;
}

/**
 * Whether `address` is the address without the parameter of a language variant that was taken before it was found; it is
 * then counted as left out. Asked of a landing only: an address that redirects to the taken variant is that variant.
 */
export function isPlainOfTaken(budget: PageBudget, address: string): boolean {
  if (isVisited(budget, address) || !budget.plains.has(placeOf(address))) return false;
  budget.variants.add(address);
  return true;
}

/**
 * Whether `address` is a link of its own to count: not asked before, and no other spelling or language of a crawled page
 * or of one counted in `refusals`. It asks nothing, so it cannot say that the link leads to a page.
 */
export function isFurtherPage(budget: PageBudget, refusals: Pick<Refusals, 'notLoaded' | 'notLoadedGroups'>, address: string): boolean {
  const same = [address, ...spellingsOf(address)].map(placeOf);
  if (budget.asked.has(placeOf(address)) || budget.plains.has(placeOf(address))) return false;
  if (same.some((other) => budget.visited.has(other) || refusals.notLoaded.has(other))) return false;
  const language = languageOf(address);
  if (language === undefined) return true;
  return !budget.languages.has(language.group) && !refusals.notLoadedGroups.has(language.group) && !isVisited(budget, language.plain);
}

function takeLanguage(budget: PageBudget, address: string): void {
  const language = languageOf(address);
  if (language === undefined) return;
  if (!budget.languages.has(language.group)) budget.languages.set(language.group, address);
  budget.plains.add(placeOf(language.plain));
}

/**
 * The page URL to visit, or null when it was visited already or the page limit is reached, which `atLimit` is told. `/x`,
 * `/x/`, `/x.html` and `/x/index.html` are one page when they answer with the same title and nearly the same length; `kept`
 * marks a page kept for where it was sent, which answers differently.
 */
export async function admitPage(budget: PageBudget, cache: ProbeCache, admitted: string, kept: boolean, atLimit: () => void): Promise<string | null> {
  if (isVisited(budget, admitted)) return null;
  const spellings = kept ? [] : spellingsOf(admitted).filter((other) => !budget.kept.has(other));
  for (const other of spellings) {
    if (isVisited(budget, other) && (await isOnePage(budget, cache, other, admitted))) return null;
  }
  if (budget.visited.size >= budget.maxPages) {
    // one page counts once, however many of its addresses are linked: the count stays a floor
    if (!spellings.some((other) => budget.overLimit.has(other))) budget.overLimit.add(admitted);
    takeLanguage(budget, admitted);
    atLimit();
    return null;
  }
  budget.visited.add(placeOf(admitted));
  takeLanguage(budget, admitted);
  if (kept) budget.kept.add(admitted);
  return admitted;
}
