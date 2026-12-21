/**
 * The sentence for a crawl that stopped at its page limit (D309). The run's warning and the CLI's stderr line are this
 * one text. `moreFound` counts distinct URLs, so it is a floor: pages the unvisited ones link to were never read.
 */
export function pageLimitSentence(maxPages: number, moreFound: number): string {
  return `page limit reached: checked ${maxPages} pages and found at least ${moreFound} more; raise it with --max-pages <n> (up to 1000)`;
}
