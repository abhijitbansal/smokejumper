// What the links among several matches of one name say: links that all lead to one address are one choice (D437) when
// they are surely plain. In doubt the step stays open.
import { DESTRUCTIVE_WORDS, destructiveRoute, hashQueryListed } from '@smokejumper/core';
import { hasListedQuery } from '@smokejumper/spec';
import type { Locator as PwLocator } from 'playwright';

/**
 * `one`: every match is a plain link to one and the same address. `different`: plain links, not all to one. `acting`: one
 * address, and a visit of it does something. `deed`: one address, under a name that signs out or deletes. `unclear`: a
 * link is among the matches and they are not all surely plain. `none`: no match is a link.
 */
export type Places = 'one' | 'different' | 'acting' | 'deed' | 'unclear' | 'none';

/** What a reason ends with for each. */
export const PLACES_NOTE: Readonly<Record<Places, string>> = {
  one: '',
  none: '',
  different: '; they lead to different places',
  unclear: '; they are not all plain links, so one is not taken for the others',
  acting: '; their address signs out, deletes or is named by crawl.excludeQuery, so none is taken on its own',
  deed: '; the step signs out or deletes, so none of the links is taken on its own',
};

/**
 * Attributes by which a script or a library handles a click: by their beginning, and by their whole name. A plain
 * `onclick` is not among them: it is compared, so that links a client router handles the same way are one choice (D647).
 */
const HANDLED = {
  // the two click attributes of Datastar take modifiers in their name (`data-on:click__once`)
  prefixes: ['on', '@', 'v-on:', 'x-on:', 'hx-', 'data-hx-', 'wire:', 'phx-', 'up-', 'data-on-click', 'data-on:click'],
  names: [
    ...['ng-click', 'data-ng-click', 'jsaction', 'data-confirm', 'data-remote', 'data-method', 'data-action', 'data-toggle', 'data-bs-toggle', 'data-dismiss', 'data-bs-dismiss', 'data-turbo-method', 'data-turbo-confirm'],
    // hyperscript, Turbo streams, Flowbite, jQuery Mobile and the browser's own popover
    ...['_', 'data-turbo-stream', 'data-modal-toggle', 'data-ajax', 'popovertarget'],
  ],
};

/**
 * Besides `data-*`, what a person or a script can tell two links to one address apart by; `alt` is a picture's inside. An
 * empty `alt` tells nothing, and neither does an `alt`, a `title` or an `aria-label` that only says the link's own name.
 */
const TOLD_APART = ['id', 'title', 'aria-label', 'aria-describedby', 'aria-labelledby', 'alt'];

/**
 * `data-*` attributes that say nothing about what a click does, so a header and a footer link may differ in them: test
 * labels, and the markers a build tool writes for scoped styles. A closed list.
 */
const UNTELLING = {
  prefixes: ['data-v-', 'data-astro-cid-', 'data-astro-source-', 'data-s-'],
  names: ['data-testid', 'data-test', 'data-test-id', 'data-cy', 'data-qa'],
};

/**
 * More words that take something away, for the choice among links only: the list of the signed-in guard, which decides
 * what may be opened at all, stays as it is. Each is matched where a word begins.
 */
const MORE_DEEDS = ['remove', 'log me out', 'cancel subscription', 'close account', 'erase', 'trash', 'revoke', 'discard', 'clear all', 'löschen', 'supprimer'];

/**
 * Whether the words a step names something with sign out, delete or take something away: a word of the list of the
 * signed-in guard begins one of them, or two of them written together (`Sign out`, `log-out`), or they hold one of
 * `MORE_DEEDS`.
 */
export function namesADeed(words: string): boolean {
  const parts = words.normalize('NFC').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const read = [...parts, ...parts.slice(1).map((part, i) => `${parts[i]}${part}`)];
  const said = ` ${parts.join(' ')}`;
  return read.some((word) => DESTRUCTIVE_WORDS.some((destructive) => word.startsWith(destructive))) || MORE_DEEDS.some((deed) => said.includes(` ${deed}`));
}

/**
 * Reads where the matches lead. A link is surely plain when nothing on it says that a script handles the click, its
 * address as written is no fragment, its address does not end as a placeholder does (a bare `#`, `#!`, `#0` or `?`), and
 * it does not lead to the path the flow is on. Two such links are one place when their address as the browser resolves
 * it (query and fragment too), their target, their `download`, their `onclick`, the attributes of `TOLD_APART` and their
 * `data-*` attributes are the same, the `data-*` of `UNTELLING` aside. A listener added by script is not seen. `control` selects
 * what a person can act on, as `severalMatches` counts it; `listed` is `crawl.excludeQuery`.
 */
export async function placesOf(matches: PwLocator, control: string, listed: readonly string[]): Promise<Places> {
  const found = await matches.evaluateAll(
    (nodes, { selector, handled, untelling, apart }) =>
      nodes.map((node) => {
        const at = node.closest(selector);
        // nothing of an element that is no link is read: a page can act on a read, and the reason reads its name after this
        if (!(at instanceof HTMLAnchorElement || at instanceof HTMLAreaElement)) return { isLink: at?.matches('[role="link"]') === true, place: null, data: '', own: '', saidAgain: false };
        const href = at.getAttribute('href')?.trim() ?? '';
        const role = at.getAttribute('role');
        const attributes = [at, ...at.querySelectorAll('*')].flatMap((e) => [...e.attributes]);
        const scripted = attributes.some(({ name }) => name !== 'onclick' && (handled.names.includes(name) || handled.prefixes.some((prefix) => name.startsWith(prefix))));
        /** The path of an address, the same with and without a slash at its end. */
        const path = (address: string): string => {
          const url = new URL(address);
          return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
        };
        // a fragment as written is a placeholder whatever a `base` makes of it, and so is `/#` or `./?`, written after a path
        const placeholder = href.startsWith('#') || /(#[!0]?|\?)$/.test(at.href);
        const plain = href !== '' && !placeholder && /^https?:$/.test(at.protocol) && (role === null || role === 'link' || role === 'menuitem') && !scripted && path(at.href) !== path(location.href);
        const target = at.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target') ?? '';
        const tells = (name: string): boolean =>
          apart.includes(name) || name === 'onclick' || (name.startsWith('data-') && !untelling.names.includes(name) && !untelling.prefixes.some((prefix) => name.startsWith(prefix)));
        /** Words compared whatever their case and the space in them. */
        const words = (text: string | null): string => (text ?? '').replace(/\s+/g, '').toLowerCase();
        const alts = attributes.filter(({ name }) => name === 'alt').map(({ value }) => words(value));
        // what is written in the link: its words, else what its pictures say
        const written = words(at.textContent) || alts.join('');
        // the link's own name: its label, else what is written in it, else its title
        const own = words(at.getAttribute('aria-label')) || written || words(at.getAttribute('title'));
        /**
         * Whether the attribute only says the link's name: the `alt` of a picture in it, or the link's own `title` or label.
         * A label or title of something inside the link names a part of it. A label says the name by saying what is written,
         * or by being all there is.
         */
        const again = ({ name, value, ownerElement }: Attr): boolean => {
          if (name === 'aria-label') return ownerElement === at && (written === '' || words(value) === written);
          return (name === 'alt' || (name === 'title' && ownerElement === at)) && own !== '' && words(value) === own;
        };
        const idle = (attribute: Attr): boolean => (attribute.name === 'alt' && words(attribute.value) === '') || again(attribute);
        const data = JSON.stringify(attributes.filter((attribute) => tells(attribute.name) && !idle(attribute)).map(({ name, value }) => `${name}=${value}`).sort());
        const saidAgain = attributes.some(again);
        return { isLink: true, place: plain ? { url: at.href, target: target === '_self' ? '' : target, download: at.getAttribute('download') } : null, data, own, saidAgain };
      }),
    { selector: control, handled: HANDLED, untelling: UNTELLING, apart: TOLD_APART },
  );
  if (!found.some((match) => match.isLink)) return 'none';
  const places = found.flatMap((match) => match.place ?? []);
  const [first] = places;
  if (first === undefined || places.length < found.length) return 'unclear';
  if (new Set(places.map((place) => JSON.stringify(place))).size > 1) return 'different';
  if (new Set(found.map((match) => match.data)).size > 1) return 'unclear';
  // an attribute set aside as a link's name is nothing to set aside when the links are not under one name
  if (found.some((match) => match.saidAgain) && new Set(found.map((match) => match.own)).size > 1) return 'unclear';
  const url = new URL(first.url);
  return destructiveRoute(url) !== undefined || hasListedQuery(url, listed) || hashQueryListed(url, listed) ? 'acting' : 'one';
}
