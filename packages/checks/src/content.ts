/**
 * The `content` check: text that shows a missing value, placeholder text, a translation key, and a loader that never stops
 * (D581). All are advisory: a finding never fails a run, and a page it cannot read is a warning.
 */
import type { Page, Request } from 'playwright';
import { redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { isAboutLorem, textFault, type ContentRule, type TextFault } from './content-rules';
import { LOADER_HELPERS, scanLoaders, scanText, TEXT_HELPERS, type ContentArg, type Loader, type TextRun, type TextScan } from './content-scan';
import { evalInPage } from './in-page';
import { flagOf, listOf, numberOf, recordOf, selectorOf, stringOf } from './scan-answer';

const CAP = 5000;
const MAX_RUNS = 200;
const MAX_RUN_CHARS = 200;
const MAX_PER_RULE = 10;
const MAX_LOADERS = 10;
const SHOWN_CHARS = 80;
const BUDGET_MS = 3000;
/** A loader is looked for again this long after it was first seen. */
const RECHECK_MS = 1000;
/** A text node that holds no part of this can be no part of a fault; `content-rules.ts` judges the line it is in. */
const WANTED = String.raw`undefined|null|NaN|\[object Object\]|Invalid Date|[Ll]orem [Ii]psum|\{\{|\$\{|^\s*[a-z][a-zA-Z0-9]*[._][a-z][a-zA-Z0-9_.]*\s*$`;
/** Code, editors, and what somebody typed. */
const EXCLUDED = 'code, pre, kbd, samp, var, tt, textarea, input, select, script, style, template, noscript, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .cm-editor, .CodeMirror, .ace_editor, [class*="language-"]';

const runOf = (value: unknown): TextRun => {
  const r = recordOf(value);
  return { text: stringOf(r['text']).slice(0, MAX_RUN_CHARS), selector: selectorOf(r['selector']), kind: stringOf(r['kind']), ignoreIdx: numberOf(r['ignoreIdx']) };
};

function textScanOf(value: unknown): TextScan {
  const scan = recordOf(value);
  return {
    runs: listOf(scan['runs'], MAX_RUNS).map(runOf),
    headings: listOf(scan['headings'], 6).map(stringOf),
    cut: flagOf(scan['cut']),
    late: flagOf(scan['late']),
    viewportWidth: numberOf(scan['viewportWidth']),
  };
}

const loaderOf = (value: unknown): Loader => {
  const l = recordOf(value);
  return { selector: selectorOf(l['selector']), ignoreIdx: numberOf(l['ignoreIdx']) };
};

/** A fault and the first element it was seen in; `sameKind` counts the other elements of that kind. */
type Found = TextRun & TextFault & { sameKind: number };

/** One finding for alike elements, and at most `MAX_PER_RULE` of a rule: a key is named by its own text. */
export function foldFaults(runs: readonly TextRun[], loremPage: boolean): { found: Found[]; cut: boolean } {
  const byKey = new Map<string, Found>();
  const counts = new Map<ContentRule, number>();
  let cut = false;
  for (const run of runs) {
    const fault = textFault(run.text, { loremPage });
    if (fault === null) continue;
    const key = JSON.stringify(fault.rule === 'translation-key' ? [fault.rule, fault.token, run.ignoreIdx] : [fault.rule, fault.token, run.kind, run.ignoreIdx]);
    const known = byKey.get(key);
    if (known !== undefined) {
      known.sameKind++;
      continue;
    }
    const count = counts.get(fault.rule) ?? 0;
    if (count >= MAX_PER_RULE) cut = true;
    else {
      counts.set(fault.rule, count + 1);
      byKey.set(key, { ...run, ...fault, sameKind: 0 });
    }
  }
  return { found: [...byKey.values()], cut };
}

function messageOf(f: Found): string {
  const text = redactAndCut(f.text, SHOWN_CHARS);
  const token = redactAndCut(f.token, SHOWN_CHARS);
  if (f.rule === 'raw-value') return `"${text}" shows ${token} where a value belongs`;
  if (f.rule === 'translation-key') return `The translation key ${token} is shown in place of its text`;
  return f.token === 'lorem ipsum' ? `"${text}" is placeholder text that was never replaced` : `"${text}" shows ${token}, which was never filled in`;
}

class ContentSession implements CheckSession {
  /** Requests to the page's own origin with no answer yet: a loader that waits for one is not stuck. */
  private readonly pending = new Set<Request>();
  private scan: TextScan | null = null;
  private loaders: Loader[] = [];
  private failure: string | null = null;
  private cut = false;
  constructor(private readonly ctx: CheckContext) {}

  async setup(page: Page): Promise<void> {
    page.on('request', (request) => {
      if (URL.parse(request.url())?.origin === this.ctx.origin) this.pending.add(request);
    });
    page.on('requestfinished', (request) => this.pending.delete(request));
    page.on('requestfailed', (request) => this.pending.delete(request));
  }

  private arg(): ContentArg {
    return { ignore: this.ctx.suppressions.map((s) => s.pattern), cap: CAP, maxRuns: MAX_RUNS, maxRun: MAX_RUN_CHARS, wanted: WANTED, excluded: EXCLUDED, budgetMs: BUDGET_MS };
  }

  private async loadersNow(page: Page): Promise<Loader[]> {
    if (this.pending.size > 0) return [];
    return listOf(await evalInPage(page, scanLoaders, this.arg(), LOADER_HELPERS), MAX_LOADERS).map(loaderOf);
  }

  /** A loader is stuck when it is there twice, 1 s apart, with nothing on the way either time. Only a page with one waits. */
  private async stuckLoaders(page: Page): Promise<Loader[]> {
    const first = await this.loadersNow(page);
    if (first.length === 0) return [];
    await page.waitForTimeout(RECHECK_MS);
    const seen = new Set(first.map((l) => l.selector));
    return (await this.loadersNow(page)).filter((l) => seen.has(l.selector));
  }

  async collect(page: Page): Promise<void> {
    try {
      this.scan = textScanOf(await evalInPage(page, scanText, this.arg(), TEXT_HELPERS));
      this.loaders = await this.stuckLoaders(page);
    } catch (error) {
      this.failure = `content could not read the page: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  warnings(): string[] {
    if (this.failure !== null) return [this.failure];
    return this.scan?.late ? [`content stopped after ${BUDGET_MS / 1000} s and examined part of the page only`] : [];
  }

  /** `content` when it looked at part of the page only, or had more faults of a rule than it takes. */
  capped(): string[] {
    return this.failure !== null || this.cut || this.scan?.cut || this.scan?.late ? ['content'] : [];
  }

  private finding(rule: string, target: string, message: string, at: { selector: string; ignoreIdx: number }, details: Record<string, unknown>): RawFinding {
    const ignored = at.ignoreIdx >= 0 ? this.ctx.suppressions[at.ignoreIdx] : undefined;
    return {
      checkId: 'content',
      severity: 'medium',
      gating: false,
      message,
      target,
      selector: at.selector,
      details: { ruleId: rule, viewportWidth: this.scan?.viewportWidth, ...details },
      ...(ignored ? { suppressedBy: ignored } : {}),
    };
  }

  async evaluate(): Promise<RawFinding[]> {
    if (this.scan === null) return [];
    const { found, cut } = foldFaults(this.scan.runs, isAboutLorem(this.scan.headings));
    this.cut = cut;
    const texts = found.map((f) => {
      const target = `${f.rule}:${f.rule === 'translation-key' ? redactAndCut(f.token, SHOWN_CHARS) : f.selector}`;
      return this.finding(f.rule, target, messageOf(f), f, { token: redactAndCut(f.token, SHOWN_CHARS), ...(f.sameKind > 0 ? { sameKind: f.sameKind } : {}) });
    });
    const loaders = this.loaders.map((l) => this.finding('stuck-loading', `stuck-loading:${l.selector}`, `${l.selector} is still loading after the page settled, with nothing on the way`, l, {}));
    return [...texts, ...loaders];
  }
}

export const content: CheckPlugin = {
  id: 'content',
  listener: false,
  needsPage: false,
  create: (ctx) => new ContentSession(ctx),
};
