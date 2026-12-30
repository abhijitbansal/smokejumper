/**
 * Whose an origin is. A script of another site is not the owner's to fix, while a CDN or an asset host under the site's own
 * domain is part of the site.
 */

// it lives with the read that runs it in the page, where a function can call nothing of another module
import { domainOf } from './security-dom';

/** Whether `origin` is one of `own` (the page's origin and those the config names) or a host of the domain of one. */
export function isOwnSite(origin: string, own: readonly string[]): boolean {
  if (own.includes(origin)) return true;
  const domain = domainOf(origin);
  return domain !== null && own.some((one) => domainOf(one) === domain);
}
