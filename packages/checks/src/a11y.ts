import axe from 'axe-core';
import type { Page } from 'playwright';
import { maskCutShapes, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding, type Severity } from '@smokejumper/core';
import type { Suppression } from '@smokejumper/spec';
import { evalInPage } from './in-page';

/** The axe tags the check runs; exported so that a test can hold the comparison's table of document rules to the rules that these enable. */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const AXE_TIMEOUT_MS = 15_000;
/** The most characters of an element's HTML that a finding shows. */
const MAX_HTML_CHARS = 200;

interface RuleResult {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: Array<{ selector: string; html: string; suppressedIdx: number }>;
}

// The functions down to `runAxe` run in the page (evalInPage sends them as source, D71): each refers to nothing but the
// page's globals and the others, so it takes what it reads as a parameter.

interface AxeNode {
  target: Array<string | string[]>;
  html: string;
}
interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
}
type IgnoreRule = { rule: string; selector: string | null };

/** The element a plain selector of axe names, or null (a frame or shadow path is not a selector of this document). */
function elementOf(first: string | string[] | undefined): Element | null {
  if (typeof first !== 'string') return null;
  try {
    return document.querySelector(first);
  } catch {
    return null;
  }
}

/** The index of the ignore rule that covers this violation on this element, or -1. */
function ignoredBy(ignore: IgnoreRule[], ruleId: string, el: Element | null): number {
  return ignore.findIndex((rule) => {
    if (rule.rule !== ruleId) return false;
    if (rule.selector === null) return true;
    if (!el) return false;
    try {
      return el.closest(rule.selector) !== null;
    } catch {
      return false;
    }
  });
}

/**
 * axe shortens each attribute value of a large element, and a shortened secret has no shape left to know it by: the
 * element's own opening tag holds the values whole, so Node can mask them before it cuts. Only where the selector
 * is the element's own: a frame or a shadow root gives a path, and `el` is then not the element
 */
function wholeHtml(n: AxeNode, el: Element | null): string {
  if (!el || n.target.length !== 1 || el.outerHTML === n.html) return n.html;
  const tag = document.implementation.createHTMLDocument('').importNode(el, false).outerHTML;
  const closing = `</${el.localName}>`;
  return tag.endsWith(closing) ? tag.slice(0, -closing.length) : tag;
}

function nodeResult(v: AxeViolation, n: AxeNode, ignore: IgnoreRule[]): RuleResult['nodes'][number] {
  const first = n.target[0];
  const selector = typeof first === 'string' ? first : (first ?? []).join(' ');
  const el = elementOf(first);
  const suppressedIdx = ignoredBy(ignore, v.id, el);
  // bounded for the way back only: what the finding shows is masked first and cut in Node
  return { selector, html: wholeHtml(n, el).slice(0, 100_001), suppressedIdx };
}

async function runAxe(arg: { tags: string[]; ignore: IgnoreRule[] }): Promise<RuleResult[]> {
  const w = window as unknown as {
    axe: { run(context: Document, options: unknown): Promise<{ violations: AxeViolation[] }> };
  };
  // axe preloads the CSSOM by default, which fetches each stylesheet it cannot read: a request the app never made, and a
  // console error under a strict `connect-src`. No rule of `AXE_TAGS` reads it; `no-autoplay-audio` reads the media (D429)
  const res = await w.axe.run(document, {
    runOnly: { type: 'tag', values: arg.tags },
    resultTypes: ['violations'],
    preload: { assets: ['media'] },
  });
  return res.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    helpUrl: v.helpUrl,
    nodes: v.nodes.map((n) => nodeResult(v, n, arg.ignore)),
  }));
}

/** What `runAxe` calls, in the page, by name. */
const AXE_HELPERS = [elementOf, ignoredBy, wholeHtml, nodeResult];

const SEVERITY: Record<string, { severity: Severity; gating: boolean }> = {
  critical: { severity: 'critical', gating: true },
  serious: { severity: 'high', gating: true },
  moderate: { severity: 'medium', gating: false },
  minor: { severity: 'low', gating: false },
};

class A11ySession implements CheckSession {
  private results: RuleResult[] = [];
  private readonly rules: Array<{ rule: string; selector: string | null }>;

  constructor(private readonly ctx: CheckContext) {
    this.rules = ctx.suppressions.map((s) => {
      const trimmed = s.pattern.trim();
      const cut = trimmed.search(/\s/);
      return cut === -1
        ? { rule: trimmed, selector: null }
        : { rule: trimmed.slice(0, cut), selector: trimmed.slice(cut).trim() };
    });
  }

  async setup(): Promise<void> {}

  async collect(page: Page): Promise<void> {
    await page.evaluate(axe.source);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`axe did not finish within ${AXE_TIMEOUT_MS} ms`)), AXE_TIMEOUT_MS);
    });
    try {
      this.results = await Promise.race([
        evalInPage(page, runAxe, { tags: AXE_TAGS, ignore: this.rules }, AXE_HELPERS),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async evaluate(): Promise<RawFinding[]> {
    const out: RawFinding[] = [];
    // D408: a violation fails the run only where the config asks for it; the severity says how bad it is either way
    const gate = this.ctx.a11y?.gate === true;
    for (const rule of this.results) {
      const mapping = SEVERITY[rule.impact ?? 'minor'] ?? { severity: 'low' as Severity, gating: false };
      // Every node is emitted: the cap of 10 per rule runs in `buildReport`, after the baseline status is known (D174).
      for (const node of rule.nodes) {
        const suppression: Suppression | undefined =
          node.suppressedIdx >= 0 ? this.ctx.suppressions[node.suppressedIdx] : undefined;
        const finding: RawFinding = {
          checkId: 'a11y',
          severity: mapping.severity,
          gating: gate && mapping.gating && suppression === undefined,
          message: `${rule.help} (${rule.id}) at ${node.selector}`,
          target: `${rule.id} ${node.selector}`,
          selector: node.selector,
          details: {
            ruleId: rule.id,
            impact: rule.impact,
            help: rule.help,
            helpUrl: rule.helpUrl,
            // for the HTML that only axe could give: a secret it shortened is masked on its prefix
            html: redactAndCut(maskCutShapes(node.html), MAX_HTML_CHARS),
          },
        };
        if (suppression) finding.suppressedBy = suppression;
        out.push(finding);
      }
    }
    return out;
  }
}

export const a11y: CheckPlugin = {
  id: 'a11y',
  listener: false,
  create: (ctx) => new A11ySession(ctx),
};
