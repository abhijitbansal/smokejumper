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

/** What can paint a text in another colour than its styles give; `details.contrast.dimmedBy` holds no other word. */
const PAINTS = ['opacity', 'fill', 'filter', 'blend', 'backdrop', 'clip', 'animation'] as const;
type Paint = (typeof PAINTS)[number];

interface RuleResult {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: Array<{ selector: string; html: string; suppressedIdx: number; contrast?: unknown; dimmedBy?: Contrast['dimmedBy'] }>;
}

// The functions down to `runAxe` run in the page (evalInPage sends them as source, D71): each refers to nothing but the
// page's globals and the others, so it takes what it reads as a parameter.

interface AxeNode {
  target: Array<string | string[]>;
  html: string;
  /** The checks of the rule that found the fault; `color-contrast` keeps what it measured in the first one's `data`. */
  any?: Array<{ data?: unknown }>;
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

/** Whether an animation of an element changes a colour: its keyframes set one, or a custom property that one may read. */
function recolours(animation: Animation): boolean {
  const effect = animation.effect as KeyframeEffect | null;
  const colours = ['color', 'backgroundColor', 'backgroundImage', 'webkitTextFillColor'];
  return effect !== null && effect.getKeyframes().some((frame) => Object.keys(frame).some((key) => key.startsWith('--') || colours.includes(key)));
}

/** What the style of one element, or an animation on it, does to the colours of the text inside it. */
function paintsOn(node: Element): Paint[] {
  const style = getComputedStyle(node);
  const found: Paint[] = [];
  if (Number(style.opacity) < 1) found.push('opacity');
  if (style.filter !== 'none') found.push('filter');
  if (style.mixBlendMode !== 'normal') found.push('blend');
  if (style.backdropFilter !== 'none') found.push('backdrop');
  if (style.backgroundClip.includes('text')) found.push('clip');
  if (node.getAnimations().some(recolours)) found.push('animation');
  return found;
}

/**
 * What makes the colour that shows another than the `color` of the text: what `paintsOn` finds on the element or on one
 * around it, and a `-webkit-text-fill-color` of its own. Undefined where the element is not in this document (a frame or a
 * shadow root) or could not be read, so that "nothing" is only said of an element that was read.
 */
function dimmedBy(el: Element | null): Paint[] | undefined {
  if (!el) return undefined;
  try {
    const found: Paint[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      for (const paint of paintsOn(node)) if (!found.includes(paint)) found.push(paint);
    }
    const style = getComputedStyle(el);
    if (style.webkitTextFillColor !== style.color) found.push('fill');
    return found;
  } catch {
    return undefined;
  }
}

function nodeResult(v: AxeViolation, n: AxeNode, ignore: IgnoreRule[]): RuleResult['nodes'][number] {
  const first = n.target[0];
  const selector = typeof first === 'string' ? first : (first ?? []).join(' ');
  const el = elementOf(first);
  const suppressedIdx = ignoredBy(ignore, v.id, el);
  // bounded for the way back only: what the finding shows is masked first and cut in Node. A target of several steps is in a
  // frame, and `el` is then the frame and not the element
  const contrast = v.id === 'color-contrast' ? { contrast: n.any?.[0]?.data, dimmedBy: dimmedBy(n.target.length === 1 ? el : null) } : {};
  return { selector, html: wholeHtml(n, el).slice(0, 100_001), suppressedIdx, ...contrast };
}

/**
 * Whether an element is a focus guard: what a dialog or a menu puts at its ends to keep the focus inside. It is an empty
 * `div`, `span` or `button` (a guard may be a button of 1 px) that takes the focus, with no name and nothing to edit, at
 * most 1 px and hidden from screen readers, all on purpose. A `div` or a `span` takes the focus only by a `tabindex`; a
 * button does by itself, so none is asked of it.
 */
export function isFocusGuard(el: Element | null): boolean {
  if (!el || el.getAttribute('aria-hidden') !== 'true' || (el as HTMLElement).tabIndex < 0) return false;
  if (el.localName !== 'button' && !(['div', 'span'].includes(el.localName) && el.hasAttribute('tabindex'))) return false;
  if (['aria-label', 'aria-labelledby', 'title', 'contenteditable'].some((name) => el.hasAttribute(name))) return false;
  if (el.children.length > 0 || (el.textContent ?? '').trim() !== '') return false;
  const { width, height } = el.getBoundingClientRect();
  return width <= 1 && height <= 1;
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
    nodes: v.nodes
      .filter((n) => v.id !== 'aria-hidden-focus' || !isFocusGuard(elementOf(n.target[0])))
      .map((n) => nodeResult(v, n, arg.ignore)),
  }));
}

/** What `runAxe` calls, in the page, by name. */
const AXE_HELPERS = [elementOf, ignoredBy, wholeHtml, recolours, paintsOn, dimmedBy, nodeResult, isFocusGuard];

const SEVERITY: Record<string, { severity: Severity; gating: boolean }> = {
  critical: { severity: 'critical', gating: true },
  serious: { severity: 'high', gating: true },
  moderate: { severity: 'medium', gating: false },
  minor: { severity: 'low', gating: false },
};

/**
 * Rules whose axe impact says more than a visitor meets, so they read `low` (D430). Only the severity: whether a rule fails
 * a run under the gate stays what axe's impact says, so nothing that gated stops gating.
 */
const SEVERITY_OF_RULE: Readonly<Record<string, { severity: Severity; reason: string }>> = {
  'landmark-unique': { severity: 'low', reason: 'two landmarks of one name slow down a screen reader user, and nothing is out of reach' },
  region: { severity: 'low', reason: 'content outside a landmark is read in order all the same' },
  'scrollable-region-focusable': { severity: 'low', reason: 'some browsers scroll such a box from the keyboard without it, and most are small boxes of text' },
};

/** What `color-contrast` measured, for the report: the ratio found, the ratio needed and the two colours. */
export interface Contrast {
  ratio: number;
  needed: number;
  fg: string;
  bg: string;
  /** what paints the text in another colour than its `color`, empty when nothing does; absent where it could not be read */
  dimmedBy?: Paint[];
}

const COLOUR = /^#[0-9a-f]{6}$/i;

/** The list the page sent, when it is a list of these words only: a page can change what its own built-ins answer. */
function paintsOf(value: unknown): Paint[] | undefined {
  return Array.isArray(value) && value.every((paint) => (PAINTS as readonly unknown[]).includes(paint)) ? (value as Paint[]) : undefined;
}

/** axe's `data` of a contrast node, or undefined when a part of it is missing: a colour it could not tell, a picture behind. */
function contrastOf(data: unknown): Contrast | undefined {
  const { contrastRatio, expectedContrastRatio, fgColor, bgColor } = (data ?? {}) as Record<string, unknown>;
  const needed = typeof expectedContrastRatio === 'string' ? Number.parseFloat(expectedContrastRatio) : Number.NaN;
  if (typeof contrastRatio !== 'number' || !Number.isFinite(contrastRatio) || !Number.isFinite(needed)) return undefined;
  if (typeof fgColor !== 'string' || typeof bgColor !== 'string' || !COLOUR.test(fgColor) || !COLOUR.test(bgColor)) return undefined;
  return { ratio: contrastRatio, needed, fg: fgColor, bg: bgColor };
}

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
        const found = contrastOf(node.contrast);
        const paints = paintsOf(node.dimmedBy);
        const contrast = found && paints ? { ...found, dimmedBy: paints } : found;
        const measured = contrast ? ` (${contrast.ratio}:1, needs ${contrast.needed}:1)` : '';
        const finding: RawFinding = {
          checkId: 'a11y',
          severity: SEVERITY_OF_RULE[rule.id]?.severity ?? mapping.severity,
          gating: gate && mapping.gating && suppression === undefined,
          message: `${rule.help} (${rule.id}) at ${node.selector}${measured}`,
          target: `${rule.id} ${node.selector}`,
          selector: node.selector,
          details: {
            ruleId: rule.id,
            impact: rule.impact,
            help: rule.help,
            helpUrl: rule.helpUrl,
            // for the HTML that only axe could give: a secret it shortened is masked on its prefix
            html: redactAndCut(maskCutShapes(node.html), MAX_HTML_CHARS),
            ...(contrast ? { contrast } : {}),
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
