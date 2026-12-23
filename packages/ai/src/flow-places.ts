// What the links among several matches of one name say: links that all lead to one address are one choice (D437).
import { destructiveRoute, hashQueryListed } from '@smokejumper/core';
import { hasListedQuery } from '@smokejumper/spec';
import type { Locator as PwLocator } from 'playwright';

/**
 * `one`: every match is a plain link to one and the same address. `different`: plain links, not all to one. `acting`: one
 * address, and a visit of it does something. `unclear`: a link is among the matches and not all of them are plain links.
 * `none`: no match is a link.
 */
export type Places = 'one' | 'different' | 'acting' | 'unclear' | 'none';

/** What a reason ends with for each. */
export const PLACES_NOTE: Readonly<Record<Places, string>> = {
  one: '',
  none: '',
  different: '; they lead to different places',
  unclear: '; they are not all plain links, so one is not taken for the others',
  acting: '; their address signs out, deletes or is named by crawl.excludeQuery, so none is taken on its own',
};

/** The attributes by which a click on a link can be seen to do more than follow it. A listener added by script is not seen. */
const SCRIPTED = ['onclick', 'ondblclick', 'onauxclick', 'onmousedown', 'onmouseup', 'onpointerdown', 'onpointerup', 'ontouchstart', 'ontouchend', 'data-method', 'data-turbo-method'];

/**
 * Reads where the matches lead. Two links are one place when their address as the browser resolves it (query and fragment
 * too), their target and their `download` are the same. `control` selects what a person can act on, as `severalMatches`
 * counts it; `listed` is `crawl.excludeQuery`.
 */
export async function placesOf(matches: PwLocator, control: string, listed: readonly string[]): Promise<Places> {
  const found = await matches.evaluateAll(
    (nodes, { selector, scripted }) =>
      nodes.map((node) => {
        const at = node.closest(selector);
        // nothing of an element that is no link is read: a page can act on a read, and the reason reads its name after this
        if (!(at instanceof HTMLAnchorElement || at instanceof HTMLAreaElement)) return { isLink: at?.matches('[role="link"]') === true, place: null };
        const href = at.getAttribute('href')?.trim() ?? '';
        const role = at.getAttribute('role');
        const plain =
          href !== '' &&
          href !== '#' &&
          /^https?:$/.test(at.protocol) &&
          (role === null || role === 'link' || role === 'menuitem') &&
          ![at, ...at.querySelectorAll('*')].some((e) => scripted.some((name) => e.hasAttribute(name)));
        const target = at.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target') ?? '';
        return { isLink: true, place: plain ? { url: at.href, target: target === '_self' ? '' : target, download: at.getAttribute('download') } : null };
      }),
    { selector: control, scripted: SCRIPTED },
  );
  if (!found.some((match) => match.isLink)) return 'none';
  const places = found.flatMap((match) => match.place ?? []);
  const [first] = places;
  if (first === undefined || places.length < found.length) return 'unclear';
  if (new Set(places.map((place) => JSON.stringify(place))).size > 1) return 'different';
  const url = new URL(first.url);
  return destructiveRoute(url) !== undefined || hasListedQuery(url, listed) || hashQueryListed(url, listed) ? 'acting' : 'one';
}
