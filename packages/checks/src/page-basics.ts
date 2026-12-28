/**
 * The `page-basics` check: a page with no title, no description, no language, no icon or no link preview, and a title that
 * routes share (D582). All are advisory: a finding never fails a run, and a page it cannot read is a warning.
 */
import type { Page, Response } from 'playwright';
import { movedPlace, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding, type Severity } from '@smokejumper/core';
import { evalInPage } from './in-page';
import { isInternalHost, judgeBasics, missingBasics, titleFact, type Missing, type PageHead } from './page-basics-rules';
import { flagOf, recordOf, stringOf } from './scan-answer';

const TITLE_CHARS = 200;
const NOINDEX = /(?:^|[\s,:])(?:noindex|none)(?:$|[\s,;])/i;

interface HeadRead extends PageHead {
  /** the `content` of the robots tags, joined */
  robots: string;
}

/** Runs in the page: what its head says. An empty value is no value. */
export function readHead(): HeadRead {
  const contents = (selector: string): string[] => Array.from(document.querySelectorAll(selector), (tag) => (tag.getAttribute('content') ?? '').trim());
  const has = (selector: string): boolean => contents(selector).some((content) => content !== '');
  return {
    title: document.title.slice(0, 1000),
    // the text a page gives for shared links describes it too: its owner did not forget it (D631)
    description: has('meta[name="description" i], meta[property="og:description" i], meta[name="og:description" i]'),
    lang: (document.documentElement.getAttribute('lang') ?? '').trim() !== '',
    icon: document.querySelector('link[rel~="icon" i][href]:not([href=""]), link[rel="apple-touch-icon" i][href]:not([href=""])') !== null,
    ogTitle: has('meta[property="og:title" i], meta[name="og:title" i]'),
    ogImage: has('meta[property="og:image" i], meta[name="og:image" i]'),
    robots: contents('meta[name="robots" i], meta[name="googlebot" i]').join(',').slice(0, 1000),
  };
}

function headOf(value: unknown): HeadRead {
  const h = recordOf(value);
  return {
    title: stringOf(h['title']).slice(0, 1000),
    description: flagOf(h['description']),
    lang: flagOf(h['lang']),
    icon: flagOf(h['icon']),
    ogTitle: flagOf(h['ogTitle']),
    ogImage: flagOf(h['ogImage']),
    robots: stringOf(h['robots']),
  };
}

const SEVERITY: Partial<Record<Missing['rule'], Severity>> = { 'missing-title': 'medium' };

class PageBasicsSession implements CheckSession {
  /** the answer to the page's own document, the last one when it was sent on */
  private document: { status: number; type: string; robots: string } | null = null;
  private head: HeadRead | null = null;
  private internal = true;
  private moved = false;
  private failure: string | null = null;
  constructor(private readonly ctx: CheckContext) {}

  async setup(page: Page): Promise<void> {
    page.on('response', (response: Response) => {
      if (!response.request().isNavigationRequest() || response.frame() !== page.mainFrame()) return;
      const headers = response.headers();
      this.document = { status: response.status(), type: headers['content-type'] ?? '', robots: headers['x-robots-tag'] ?? '' };
    });
  }

  /** An error page and a file that is no HTML are no page of the site, so nothing is asked of them. */
  private isPage(): boolean {
    const d = this.document;
    return d !== null && d.status < 400 && /\bhtml\b/i.test(d.type);
  }

  /** A browser asks for `/favicon.ico` when a page names no icon, so a picture there is one. */
  private async iconAtRoot(): Promise<boolean> {
    const answer = await this.ctx.links.check(`${this.ctx.origin}/favicon.ico`);
    return answer.status === 200 && !/\b(?:html|json|text)\b/i.test(answer.contentType ?? '');
  }

  async collect(page: Page): Promise<void> {
    if (!this.isPage()) return;
    try {
      const head = headOf(await evalInPage(page, readHead, null));
      // a site that is not to be indexed, a signed-in run and a private network are internal
      this.internal = this.ctx.anonymous !== true || NOINDEX.test(head.robots) || NOINDEX.test(this.document?.robots ?? '') || isInternalHost(new URL(this.ctx.origin).hostname);
      this.moved = movedPlace(this.ctx.url, page.url()) !== undefined;
      this.head = this.internal || head.icon ? head : { ...head, icon: await this.iconAtRoot() };
    } catch (error) {
      this.failure = `page-basics could not read the page: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  warnings(): string[] {
    return this.failure === null ? [] : [this.failure];
  }

  capped(): string[] {
    return this.failure === null ? [] : ['page-basics'];
  }

  runFacts(): string[] {
    // a page that was sent on shows the title of another: two addresses of one page share it by right
    if (this.head === null || this.moved) return [];
    const ignored = this.ctx.suppressions.find((s) => s.pattern.trim() === 'repeated-title');
    const title = redactAndCut(this.head.title.replace(/\s+/g, ' ').trim(), TITLE_CHARS);
    return [titleFact({ route: this.ctx.route, url: this.ctx.url, width: this.ctx.viewport.width, title, ...(ignored ? { ignored } : {}) })];
  }

  async evaluate(): Promise<RawFinding[]> {
    if (this.head === null) return [];
    return missingBasics(this.head, this.internal).map(({ rule, message }): RawFinding => {
      const ignored = this.ctx.suppressions.find((s) => s.pattern.trim() === rule);
      return {
        checkId: 'page-basics',
        severity: SEVERITY[rule] ?? 'low',
        gating: false,
        message,
        // the rule alone: the same lack on every page is one problem of the site
        target: rule,
        details: { ruleId: rule },
        ...(ignored ? { suppressedBy: ignored } : {}),
      };
    });
  }
}

export const pageBasics: CheckPlugin = {
  id: 'page-basics',
  listener: false,
  needsPage: false,
  judgeRun: judgeBasics,
  create: (ctx) => new PageBasicsSession(ctx),
};
