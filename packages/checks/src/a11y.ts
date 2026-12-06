import axe from 'axe-core';
import type { Page } from 'playwright';
import type { CheckContext, CheckPlugin, CheckSession, RawFinding, Severity } from '@smokejumper/core';
import type { Suppression } from '@smokejumper/spec';
import { evalInPage } from './in-page';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const AXE_TIMEOUT_MS = 15_000;
const MAX_NODES_PER_RULE = 10;

interface RuleResult {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: Array<{ selector: string; html: string; suppressedIdx: number }>;
}

async function runAxe(
  arg: { tags: string[]; ignore: Array<{ rule: string; selector: string | null }> },
): Promise<RuleResult[]> {
  const w = window as unknown as {
    axe: {
      run(
        context: Document,
        options: unknown,
      ): Promise<{
        violations: Array<{
          id: string;
          impact: string | null;
          help: string;
          helpUrl: string;
          nodes: Array<{ target: Array<string | string[]>; html: string }>;
        }>;
      }>;
    };
  };
  const res = await w.axe.run(document, { runOnly: { type: 'tag', values: arg.tags }, resultTypes: ['violations'] });
  return res.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    helpUrl: v.helpUrl,
    nodes: v.nodes.map((n) => {
      const first = n.target[0];
      const selector = typeof first === 'string' ? first : (first ?? []).join(' ');
      let el: Element | null = null;
      if (typeof first === 'string') {
        try {
          el = document.querySelector(first);
        } catch {
          el = null;
        }
      }
      const suppressedIdx = arg.ignore.findIndex((rule) => {
        if (rule.rule !== v.id) return false;
        if (rule.selector === null) return true;
        if (!el) return false;
        try {
          return el.closest(rule.selector) !== null;
        } catch {
          return false;
        }
      });
      return { selector, html: n.html.slice(0, 200), suppressedIdx };
    }),
  }));
}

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
        evalInPage(page, runAxe, { tags: AXE_TAGS, ignore: this.rules }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async evaluate(): Promise<RawFinding[]> {
    const out: RawFinding[] = [];
    for (const rule of this.results) {
      const mapping = SEVERITY[rule.impact ?? 'minor'] ?? { severity: 'low' as Severity, gating: false };
      // Unsuppressed nodes come first, so the cap can never cut off a node that gates behind suppressed ones.
      const ordered = [...rule.nodes.filter((n) => n.suppressedIdx < 0), ...rule.nodes.filter((n) => n.suppressedIdx >= 0)];
      const omitted = Math.max(0, ordered.length - MAX_NODES_PER_RULE);
      for (const node of ordered.slice(0, MAX_NODES_PER_RULE)) {
        const suppression: Suppression | undefined =
          node.suppressedIdx >= 0 ? this.ctx.suppressions[node.suppressedIdx] : undefined;
        const finding: RawFinding = {
          checkId: 'a11y',
          severity: mapping.severity,
          gating: mapping.gating && suppression === undefined,
          message: `${rule.help} (${rule.id}) at ${node.selector}`,
          target: `${rule.id} ${node.selector}`,
          selector: node.selector,
          details: {
            ruleId: rule.id,
            impact: rule.impact,
            helpUrl: rule.helpUrl,
            html: node.html,
            ...(omitted > 0 ? { omittedNodes: omitted } : {}),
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
