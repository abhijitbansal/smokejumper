/**
 * The `keyboard` check (D602): a control that Tab cannot reach, focus that cannot be seen, a trap for the Tab key. It uses
 * the page after everything else of the pass is read (`probe`), at the widest screen of a page. Advisory: a finding never
 * fails a run, and in doubt it says nothing.
 */
import type { Page } from 'playwright';
import type { CheckContext, CheckPlugin, CheckSession, ProbeResult, RawFinding } from '@smokejumper/core';
import { cssPath } from './css-path';
import { unreachableControls } from './keyboard-pointer';
import { endWalk, startWalk, type CssPath, type Named, type TrapFacts } from './keyboard-scan';
import { walkPage, type Walked } from './keyboard-walk';

/** The time the whole check may take on one page. */
const PROBE_MS = 8000;
/** The most findings of one rule on one page. */
const MOST_A_RULE = 10;
const NAME_CHARS = 40;

type Rule = 'unreachable' | 'invisible-focus' | 'focus-trap';

const said = (named: Named): string => {
  const name = named.name.length > NAME_CHARS ? `${named.name.slice(0, NAME_CHARS)}...` : named.name;
  return name === '' ? named.selector : `"${name}" (${named.selector})`;
};

function findingOf(ctx: CheckContext, rule: Rule, named: Named, message: string, details: Record<string, unknown> = {}): RawFinding {
  const ignored = named.ignored >= 0 ? ctx.suppressions[named.ignored] : undefined;
  return {
    checkId: 'keyboard',
    severity: 'medium',
    gating: false,
    message,
    target: `${rule} ${named.selector}`,
    selector: named.selector,
    details: { ruleId: rule, ...details },
    ...(ignored ? { suppressedBy: ignored } : {}),
  };
}

function trapFinding(ctx: CheckContext, trap: TrapFacts): RawFinding {
  const { members, missed } = trap;
  const names = members.map(said);
  const listed = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const others = `${missed} other ${missed === 1 ? 'control' : 'controls'}`;
  const message = `The Tab key stays inside ${listed}, and cannot get to ${others}`;
  return findingOf(ctx, 'focus-trap', members[0]!, message, { elements: members.map((member) => member.selector), missed });
}

function resultOf(ctx: CheckContext, unreachable: readonly Named[], walked: Walked): ProbeResult {
  const lists: Array<[Rule, readonly Named[], (named: Named) => string]> = [
    ['unreachable', unreachable, (named) => `A mouse can use ${said(named)} and the Tab key cannot reach it`],
    ['invisible-focus', walked.unseen, (named) => `Nothing changes to the eye when the Tab key reaches ${said(named)}`],
  ];
  const findings = lists.flatMap(([rule, found, message]) => found.slice(0, MOST_A_RULE).map((named) => findingOf(ctx, rule, named, message(named))));
  if (walked.trap !== null) findings.push(trapFinding(ctx, walked.trap));
  const capped = lists.filter(([rule, found]) => found.length > MOST_A_RULE || (rule === 'invisible-focus' && (walked.cut || walked.unjudged))).map(([rule]) => rule as string);
  if (walked.cut) capped.push('focus-trap');
  return { findings, ...(capped.length > 0 ? { capped } : {}) };
}

/** The rule `unreachable` reads the page as it is, so it goes first: the Tab key may open and close things. */
async function probeKeyboard(page: Page, ctx: CheckContext): Promise<ProbeResult> {
  const until = Date.now() + PROBE_MS;
  const patterns = ctx.suppressions.map((s) => s.pattern);
  const path = (await page.evaluateHandle(`(${cssPath.toString()})`)) as unknown as Awaited<ReturnType<typeof page.evaluateHandle<CssPath>>>;
  const unreachable = await unreachableControls(page, path, patterns);
  const walk = await page.evaluateHandle(startWalk);
  try {
    return resultOf(ctx, unreachable, await walkPage({ page, walk, cssPath: path, patterns, until }));
  } finally {
    await page.evaluate(endWalk, walk);
  }
}

class KeyboardSession implements CheckSession {
  constructor(private readonly ctx: CheckContext) {}
  async setup(): Promise<void> {}
  async collect(): Promise<void> {}
  async evaluate(): Promise<RawFinding[]> {
    return [];
  }

  async probe(page: Page): Promise<ProbeResult> {
    // one screen of each page: the widest, where a page shows the most of its controls
    return this.ctx.perf?.widest === false ? { findings: [] } : probeKeyboard(page, this.ctx);
  }
}

export const keyboard: CheckPlugin = {
  id: 'keyboard',
  listener: false,
  needsPage: false,
  create: (ctx) => new KeyboardSession(ctx),
};
