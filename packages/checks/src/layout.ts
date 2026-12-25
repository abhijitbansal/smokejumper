/**
 * The `layout` check: a box that stays on the screen over text or a control (`covered`), content that reaches out of its block
 * into the next one (`spills`), and a page that shows nothing for the empty lists it got (`empty`). All are advisory: a finding never fails a run, and a page it cannot read is a warning.
 */
import type { Page } from 'playwright';
import { redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { blankMain, EmptyAnswers, type EmptyPage } from './empty-page';
import { evalInPage } from './in-page';
import { LAYOUT_HELPERS, scanLayout, type LayoutCandidate, type LayoutScan } from './layout-scan';
import { flagOf, listOf, numberOf, recordOf, selectorOf, stringOf } from './scan-answer';

const ELEMENT_CAP = 5000;
const MAX_PER_RULE = 10;
const RECHECK_MS = 1000;
const MIN_BOX_PX = 40;
const TOP_BAR = { width: 0.9, height: 0.2 };
const SPILL_PX = 8;
const NAMED = 3;
/** The most characters of a covered text that a finding shows. */
const SHOWN_NAME_CHARS = 40;
const MAX_BOXES = 50;
const BUDGET_MS = 5000;
/** The length of a covered name as the scan sends it: whole, to be masked here before it is cut. */
const MAX_NAME_CHARS = 100_001;

function candidateOf(value: unknown): LayoutCandidate {
  const c = recordOf(value);
  const rule = stringOf(c['rule']);
  if (rule !== 'covered' && rule !== 'spills') throw new Error('the page gave an answer of another shape');
  return {
    rule,
    selector: selectorOf(c['selector']),
    ignoreIdx: numberOf(c['ignoreIdx']),
    ...(c['covered'] !== undefined ? { covered: listOf(c['covered'], NAMED).map((name) => stringOf(name).slice(0, MAX_NAME_CHARS)) } : {}),
    ...(c['count'] !== undefined ? { count: numberOf(c['count']) } : {}),
    ...(c['past'] !== undefined ? { past: numberOf(c['past']) } : {}),
    ...(c['sameKind'] !== undefined ? { sameKind: numberOf(c['sameKind']) } : {}),
  };
}

function scanOf(value: unknown): LayoutScan {
  const scan = recordOf(value);
  return {
    // two rules
    candidates: listOf(scan['candidates'], 2 * MAX_PER_RULE).map(candidateOf),
    examined: numberOf(scan['examined']),
    total: numberOf(scan['total']),
    cut: flagOf(scan['cut']),
    late: flagOf(scan['late']),
    viewportWidth: numberOf(scan['viewportWidth']),
  };
}

function message(c: LayoutCandidate, width: number): string {
  if (c.rule === 'covered') {
    const texts = (c.covered ?? []).map((t) => `"${t}"`).join(', ');
    const more = (c.count ?? 0) - (c.covered?.length ?? 0);
    return `${c.selector} covers ${texts}${more > 0 ? ` and ${more} more` : ''} at ${width}px`;
  }
  const like = c.sameKind === undefined ? '' : ` (and ${c.sameKind} more like it)`;
  return `Content of ${c.selector} reaches ${c.past}px past it into the block that follows, at ${width}px${like}`;
}

class LayoutSession implements CheckSession {
  private result: LayoutScan | null = null;
  private failure: string | null = null;
  private readonly answers: EmptyAnswers;
  private empty: (EmptyPage & { calls: string[] }) | null = null;
  constructor(private readonly ctx: CheckContext) {
    this.answers = new EmptyAnswers(new Set([ctx.origin, ...(ctx.apiOrigins ?? [])]));
  }

  async setup(page: Page): Promise<void> {
    this.answers.listen(page);
  }

  /** The page is read last: a list that came late has been drawn by then. */
  private async readEmpty(page: Page): Promise<void> {
    const calls = await this.answers.calls();
    if (calls.length === 0) return;
    const main = await blankMain(page, this.ctx.suppressions.map((s) => s.pattern));
    this.empty = main === null ? null : { ...main, calls };
  }

  private async measure(page: Page): Promise<LayoutScan> {
    const arg = { ignore: this.ctx.suppressions.map((s) => s.pattern), cap: ELEMENT_CAP, max: MAX_PER_RULE, minBox: MIN_BOX_PX, topBar: TOP_BAR, spill: SPILL_PX, named: NAMED, maxBoxes: MAX_BOXES, budgetMs: BUDGET_MS };
    return scanOf(await evalInPage(page, scanLayout, arg, LAYOUT_HELPERS));
  }

  /** Measured twice, 1 s apart: what is there only once is moving. */
  async collect(page: Page): Promise<void> {
    try {
      const first = await this.measure(page);
      if (first.candidates.length === 0) {
        this.result = first;
        await this.readEmpty(page);
        return;
      }
      await page.waitForTimeout(RECHECK_MS);
      const second = await this.measure(page);
      const stable = new Set(first.candidates.map((c) => `${c.rule}:${c.selector}`));
      this.result = { ...second, cut: first.cut || second.cut, late: first.late || second.late, candidates: second.candidates.filter((c) => stable.has(`${c.rule}:${c.selector}`)) };
      await this.readEmpty(page);
    } catch (error) {
      this.failure = `layout could not read the page: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  warnings(): string[] {
    if (this.failure !== null) return [this.failure];
    const r = this.result;
    const notes = r?.late ? [`layout stopped after ${BUDGET_MS / 1000} s and examined part of the page only`] : [];
    return r && r.examined < r.total ? [...notes, `layout examined ${r.examined} of ${r.total} elements`] : notes;
  }

  /** `layout` when it looked at part of the page only, or had more boxes or findings of a rule than it takes. */
  capped(): string[] {
    const r = this.result;
    return this.failure !== null || (r && (r.cut || r.late || r.examined < r.total)) ? ['layout'] : [];
  }

  async evaluate(): Promise<RawFinding[]> {
    const r = this.result;
    if (!r) return [];
    const boxes = r.candidates.map((found): RawFinding => {
      // masked before it is cut (D291): the page sends each name whole
      const c = found.covered === undefined ? found : { ...found, covered: found.covered.map((name) => redactAndCut(name, SHOWN_NAME_CHARS)) };
      const details: Record<string, unknown> = { ruleId: c.rule, viewportWidth: r.viewportWidth };
      if (c.covered !== undefined) details.covered = c.covered;
      if (c.count !== undefined) details.count = c.count;
      if (c.past !== undefined) details.past = c.past;
      if (c.sameKind !== undefined) details.sameKind = c.sameKind;
      const finding: RawFinding = {
        checkId: 'layout',
        severity: 'medium',
        gating: false,
        message: message(c, r.viewportWidth),
        target: `${c.rule}:${c.selector}`,
        selector: c.selector,
        details,
      };
      const ignored = c.ignoreIdx >= 0 ? this.ctx.suppressions[c.ignoreIdx] : undefined;
      if (ignored) finding.suppressedBy = ignored;
      return finding;
    });
    return this.empty === null ? boxes : [...boxes, this.emptyFinding(this.empty, r.viewportWidth)];
  }

  private emptyFinding({ selector, ignoreIdx, calls }: EmptyPage & { calls: string[] }, viewportWidth: number): RawFinding {
    const more = calls.length - NAMED;
    const named = `${calls.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    const ignored = ignoreIdx >= 0 ? this.ctx.suppressions[ignoreIdx] : undefined;
    return {
      checkId: 'layout',
      severity: 'medium',
      gating: false,
      message: `${selector} shows nothing below its headings and controls: ${named} answered 200 with an empty list, and the page does not say so`,
      target: `empty:${calls.slice(0, NAMED).join(' ')}`,
      selector,
      details: { ruleId: 'empty', viewportWidth, calls: calls.slice(0, NAMED) },
      ...(ignored ? { suppressedBy: ignored } : {}),
    };
  }
}

export const layout: CheckPlugin = {
  id: 'layout',
  listener: false,
  needsPage: false,
  create: (ctx) => new LayoutSession(ctx),
};
