import type { Page } from 'playwright';
import { linkProblem, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { matchesPathGlobs, type Suppression } from '@smokejumper/spec';
import { evalInPage } from './in-page';

const CONCURRENCY = 6;

interface LinkRef {
  url: string;
  path: string;
  selector: string;
}
interface Checked extends LinkRef {
  status: number | null;
  error?: string;
}

function gather(arg: { origin: string }, cssPath: (el: Element) => string): Array<{ url: string; selector: string }> {
  const seen = new Set<string>();
  const out: Array<{ url: string; selector: string }> = [];
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    let u: URL;
    try {
      u = new URL((a as HTMLAnchorElement).href);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    if (u.origin !== arg.origin) continue;
    u.hash = '';
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    out.push({ url: u.href, selector: cssPath(a) });
  }
  return out;
}

class BrokenLinksSession implements CheckSession {
  private checked: Checked[] = [];
  constructor(private readonly ctx: CheckContext) {}

  async setup(): Promise<void> {}

  async collect(page: Page): Promise<void> {
    const origin = new URL(page.url()).origin;
    const found = await evalInPage(page, gather, { origin });
    const refs: LinkRef[] = [];
    for (const f of found) {
      const u = new URL(f.url);
      // an exclude glob, or (a pass with credentials) a logout or delete path: the link is not requested
      if (this.ctx.isSkippedPath(u.pathname)) continue;
      refs.push({ url: f.url, path: u.pathname + u.search, selector: f.selector });
    }
    const checked: Array<Checked | undefined> = new Array(refs.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < refs.length; i = next++) {
        const ref = refs[i] as LinkRef;
        const res = await this.ctx.links.check(ref.url);
        // a probe that stopped before a destructive hop did not check the link: no finding either way
        if (res.skipped) continue;
        checked[i] = { ...ref, status: res.status, ...(res.error !== undefined ? { error: res.error } : {}) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, refs.length) }, worker));
    this.checked = checked.filter((c): c is Checked => c !== undefined);
  }

  async evaluate(): Promise<RawFinding[]> {
    const out: RawFinding[] = [];
    for (const c of this.checked) {
      const problem = linkProblem(c.url, c);
      if (problem === null) continue;
      const suppression: Suppression | undefined = this.ctx.suppressions.find((s) =>
        matchesPathGlobs([s.pattern], new URL(c.url).pathname),
      );
      const finding: RawFinding = {
        checkId: 'broken-links',
        ...problem,
        gating: problem.gating && suppression === undefined,
        target: `link:${c.path}`,
        selector: c.selector,
      };
      if (suppression) finding.suppressedBy = suppression;
      out.push(finding);
    }
    return out;
  }
}

export const brokenLinks: CheckPlugin = {
  id: 'broken-links',
  listener: false,
  create: (ctx) => new BrokenLinksSession(ctx),
};
