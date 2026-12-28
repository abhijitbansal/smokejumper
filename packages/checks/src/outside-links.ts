/**
 * The `outside-links` check: a link of a page to another site that leads nowhere (D600, D601). A page only hands over its
 * links; they are asked once the run is over, each address once, by `node:http` and never by the browser. Advisory: a
 * finding never fails a run.
 */
import type { Page } from 'playwright';
import { redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { evalInPage } from './in-page';
import { judgeOutside, linkFact, type LinkedPage, type OutsideSettings } from './outside-run';
import { listOf, recordOf, selectorOf, stringOf } from './scan-answer';

/** The most links one page hands over. */
const MAX_LINKS = 1000;
const TEXT_CHARS = 80;

/** Runs in the page: its links to another origin, over http or https. */
export function readOutsideLinks(most: number, cssPath: (el: Element) => string): Array<{ href: string; text: string; selector: string }> {
  const found = [];
  for (const link of document.querySelectorAll('a[href], area[href]')) {
    if (found.length >= most) break;
    let url: URL;
    try {
      // the attribute, not `.href`, which is no string on a link of an SVG
      url = new URL(link.getAttribute('href') ?? '', document.baseURI);
    } catch {
      continue;
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin === location.origin) continue;
    const named = (link.textContent ?? '').trim() || (link.getAttribute('aria-label') ?? link.querySelector('img')?.getAttribute('alt') ?? '');
    found.push({ href: url.href, text: named.replace(/\s+/g, ' ').trim().slice(0, 500), selector: cssPath(link) });
  }
  return found;
}

function linksOf(answer: unknown): LinkedPage['links'] {
  return listOf(answer, MAX_LINKS).map((entry) => {
    const link = recordOf(entry);
    return { href: stringOf(link['href']), text: redactAndCut(stringOf(link['text']), TEXT_CHARS), selector: selectorOf(link['selector']) };
  });
}

class OutsideSession implements CheckSession {
  private links: LinkedPage['links'] | null = null;
  private failure: string | null = null;
  constructor(private readonly ctx: CheckContext) {}

  async setup(): Promise<void> {}

  async collect(page: Page): Promise<void> {
    try {
      this.links = linksOf(await evalInPage(page, readOutsideLinks, MAX_LINKS));
    } catch (error) {
      this.failure = `outside-links could not read the links of the page: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  warnings(): string[] {
    return this.failure === null ? [] : [this.failure];
  }

  capped(): string[] {
    return this.failure !== null || (this.links?.length ?? 0) >= MAX_LINKS ? ['outside-links'] : [];
  }

  runFacts(): string[] {
    if (this.links === null) return [];
    const { route, url, viewport, anonymous, suppressions } = this.ctx;
    return [linkFact({ route, url, width: viewport.width, signedIn: anonymous !== true, links: this.links, ignore: suppressions })];
  }

  async evaluate(): Promise<RawFinding[]> {
    return [];
  }
}

/** `settings.network` is for tests; no config, flag or variable of a user leads to it. */
export function outsideLinksCheck(settings: OutsideSettings = {}): CheckPlugin {
  return {
    id: 'outside-links',
    listener: false,
    needsPage: false,
    afterRun: (run) => judgeOutside(run, settings),
    create: (ctx) => new OutsideSession(ctx),
  };
}

export const outsideLinks: CheckPlugin = outsideLinksCheck();
/** The check of a run whose config says `checks.outside-links.enabled: true`: on for an app on a private network too. */
export const outsideLinksByConfig: CheckPlugin = outsideLinksCheck({ enabledByConfig: true });
