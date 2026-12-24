// The words that keep several links of one name from being one choice: a step named so never takes one of them. And what
// keeps two links of one name from being one place.
import { DESTRUCTIVE_WORDS } from '@smokejumper/core';
import type { Locator as PwLocator } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { namesADeed, placesOf } from '../src/flow-places';

const PAGE = 'http://app.test/items/list';
type Attributes = Record<string, string>;

/** What the page holds of a link, as far as `placesOf` reads it; `inside` is one element in the link. */
class FakeLink {
  constructor(
    private readonly written: Attributes,
    private readonly inside: Attributes | undefined,
    private readonly base: string,
    /** the text written in the link, which the alt of a picture is no part of */
    readonly textContent = '',
  ) {}
  closest(): this {
    return this;
  }
  getAttribute(name: string): string | null {
    return this.written[name] ?? null;
  }
  hasAttribute(name: string): boolean {
    return name in this.written;
  }
  get href(): string {
    return new URL(this.written.href ?? '', this.base).href;
  }
  get protocol(): string {
    return new URL(this.href).protocol;
  }
  get attributes() {
    return Object.entries(this.written).map(([name, value]) => ({ name, value }));
  }
  querySelectorAll() {
    return this.inside === undefined ? [] : [{ attributes: Object.entries(this.inside).map(([name, value]) => ({ name, value })) }];
  }
}

interface Page {
  /** one element in each link */
  inside?: [Attributes | undefined, Attributes | undefined];
  /** the text written in each link */
  text?: [string, string];
  base?: string;
}

/** What two links of one name on the page at `PAGE` are; `base` is where the page resolves addresses from. */
function placesOfTwo(first: Attributes, second: Attributes, { inside, text, base = PAGE }: Page = {}) {
  const nodes = [new FakeLink(first, inside?.[0], base, text?.[0]), new FakeLink(second, inside?.[1], base, text?.[1])];
  const matches = { evaluateAll: async (read: (n: unknown[], arg: unknown) => unknown, arg: unknown) => read(nodes, arg) };
  return placesOf(matches as unknown as PwLocator, 'a', []);
}

describe('two links of one name', () => {
  beforeAll(() => {
    vi.stubGlobal('HTMLAnchorElement', FakeLink);
    vi.stubGlobal('HTMLAreaElement', class {});
    vi.stubGlobal('location', { href: PAGE });
    vi.stubGlobal('document', { querySelector: () => null });
  });
  afterAll(() => vi.unstubAllGlobals());

  const link = { href: '/reference' };

  it.each(['aria-describedby', 'aria-labelledby'])('are not one choice when they differ in %s', async (name) => {
    expect(await placesOfTwo({ ...link, [name]: 'row-1' }, { ...link, [name]: 'row-2' })).toBe('unclear');
  });

  it('are not one choice when the pictures inside them differ in alt', async () => {
    expect(await placesOfTwo(link, link, { inside: [{ alt: 'Ann' }, { alt: 'Bob' }] })).toBe('unclear');
  });

  // a logo link and a text link: the picture's words say nothing that the link's name does not
  it.each(['', '  ', 'Acme', '  ACME ', 'Ac me'])('are one choice when one is a picture with the alt "%s" and the other says its name', async (alt) => {
    expect(await placesOfTwo(link, link, { inside: [{ alt }, undefined], text: ['', 'Acme'] })).toBe('one');
  });

  it('are one choice when the empty alt of a picture stands beside the text of one', async () => {
    expect(await placesOfTwo(link, link, { inside: [{ alt: '' }, undefined], text: ['Acme', ' Acme '] })).toBe('one');
  });

  it('are one choice when a picture repeats the words written beside it', async () => {
    expect(await placesOfTwo(link, link, { inside: [{ alt: 'Acme' }, undefined], text: ['Acme', 'Acme'] })).toBe('one');
  });

  it.each<[string, string, string]>([
    ['says other than the other link', 'Acme logo', ''],
    ['says other than the text beside it', 'Partner', 'Acme'],
  ])('are not one choice when the alt of one %s', async (_what, alt, beside) => {
    expect(await placesOfTwo(link, link, { inside: [{ alt }, undefined], text: [beside, 'Acme'] })).toBe('unclear');
  });

  it.each(['_', 'data-on-click','data-on-click__debounce.500ms', 'data-on:click', 'data-on:click__once', 'data-turbo-stream', 'data-modal-toggle', 'data-ajax', 'popovertarget'])(
    'are not one choice when both are handled by %s',
    async (name) => {
      expect(await placesOfTwo({ ...link, [name]: 'x' }, { ...link, [name]: 'x' })).toBe('unclear');
    },
  );

  // each leads to another path than the page's, so only its ending keeps it from being plain
  it.each(['/#', './#', '/#!', '/#0', '?', '/reference#', '/reference?', '/reference?#'])('are not one choice when their address is written "%s"', async (href) => {
    expect(await placesOfTwo({ href }, { href }, { base: 'http://app.test/' })).toBe('unclear');
  });

  it.each(['/reference', '/reference#top', '/reference#0a', '/reference#!help', '/#/', '/reference?page=0', '/reference?q=why?x'])('are one choice when their address is written "%s"', async (href) => {
    expect(await placesOfTwo({ href }, { href })).toBe('one');
  });

  it('are one choice when their descriptions and pictures are the same', async () => {
    const same = { ...link, 'aria-describedby': 'row-1', 'aria-labelledby': 'name-1' };
    expect(await placesOfTwo(same, same, { inside: [{ alt: 'Docs' }, { alt: 'Docs' }] })).toBe('one');
  });
});

describe('a step that names a deed', () => {
  it.each([
    'Delete',
    'Sign out',
    'log-out',
    'Unsubscribe me',
    'Remove',
    'Remove Ann',
    'Log me out',
    'Cancel subscription',
    'Close account',
    'Erase',
    'Move to Trash',
    'Revoke access',
    'Discard',
    'Clear all',
    'Löschen',
    'LÖSCHEN',
    // the same letter written as two characters
    'Löschen',
    'Supprimer',
  ])('is told from "%s"', (words) => {
    expect(namesADeed(`Click "${words}"`)).toBe(true);
  });

  it.each(['Open', 'Docs', 'Close menu', 'Cancel', 'Clear filters', 'Log in', 'Subscription', 'Account'])('is not told from "%s"', (words) => {
    expect(namesADeed(`Click "${words}"`)).toBe(false);
  });

  it('leaves the list of the signed-in guard as it was', () => {
    expect(DESTRUCTIVE_WORDS).toEqual(['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe']);
  });
});
