import type { Page } from 'playwright';
import { matchesTextPattern, type Suppression } from '@smokejumper/spec';
import { MAX_FOLDED_TEXTS, normalizeMessage, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { asOneFinding } from './folded';

/** The most characters of a console message that a finding shows. */
const MAX_MESSAGE_CHARS = 500;

const EXTENSION_SOURCE = /^(chrome|moz|safari-web)-extension:\/\//;

/** One distinct text, as it was first logged. */
interface Text {
  raw: string;
  /** The suppression that matches `raw`. */
  suppressedBy: Suppression | undefined;
  phase: string;
  location?: string;
  /** Set while every occurrence had a top stack frame on another origin: the origin of that script. */
  scriptOrigin?: string;
}

/** The texts of one target that a spec suppresses, or those that none does. */
interface Seen {
  kind: 'console.error' | 'exception';
  target: string;
  /** By the text as the report shows it, so that texts a reader cannot tell apart are one; at most `MAX_FOLDED_TEXTS`. */
  texts: Map<string, Text>;
  count: number;
  /** More distinct texts than that were logged. */
  more: boolean;
}

/** A frame line of a V8 stack: `at fn (url:line:col)` or `at url:line:col`. */
const STACK_FRAME_URL = /^\s*at\s+(?:.*?\()?((?:https?|file):\/\/[^\s)]+?)(?::\d+){1,2}\)?\s*$/;

// a page writes `error.stack`, and the pattern takes the square of a line's length: no real frame is this long
const MAX_FRAME_LINE_CHARS = 4_000;

/** The origin of the script that threw (the top stack frame), or undefined when the stack names none. */
function topFrameOrigin(stack: string | undefined): string | undefined {
  for (const line of (stack ?? '').split('\n')) {
    const match = line.length > MAX_FRAME_LINE_CHARS ? null : STACK_FRAME_URL.exec(line);
    if (!match) continue;
    try {
      const origin = new URL(match[1] as string).origin;
      return origin === 'null' ? undefined : origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function isIgnoredConsoleError(text: string, locationUrl: string | undefined): boolean {
  if (text.startsWith('Failed to load resource')) return true;
  if (/blocked by CORS policy/.test(text)) return true;
  if (/ResizeObserver loop/.test(text)) return true;
  if (locationUrl !== undefined && EXTENSION_SOURCE.test(locationUrl)) return true;
  return false;
}

class ConsoleSession implements CheckSession {
  private readonly seen = new Map<string, Seen>();
  constructor(private readonly ctx: CheckContext) {}

  /** The page's origin, or one the app named in `apiOrigins` (its own API or asset/CDN host, D157). */
  private isFirstParty(origin: string): boolean {
    return origin === this.ctx.origin || (this.ctx.apiOrigins ?? []).includes(origin);
  }

  // digits are folded out of a target, so one target can stand for several texts. Each is kept: a rule of the config must
  // cover all of them, and those a spec suppresses are kept apart from those it does not, which decide
  private record(kind: Seen['kind'], text: string, location?: string, scriptOrigin?: string): void {
    const target = `${kind}:${normalizeMessage(text)}`;
    const shown = redactAndCut(text, MAX_MESSAGE_CHARS);
    const known = [this.seen.get(`open ${target}`), this.seen.get(`suppressed ${target}`)].map((s) => s?.texts.get(shown)).find((t) => t?.raw === text);
    const suppressedBy = known ? known.suppressedBy : this.ctx.suppressions.find((s) => matchesTextPattern(s.pattern, text));
    const key = `${suppressedBy ? 'suppressed' : 'open'} ${target}`;
    const seen: Seen = this.seen.get(key) ?? { kind, target, texts: new Map(), count: 0, more: false };
    this.seen.set(key, seen);
    seen.count++;
    const same = seen.texts.get(shown);
    if (same) {
      // one occurrence from the app's own script makes the finding the app's again
      if (scriptOrigin === undefined) delete same.scriptOrigin;
      return;
    }
    if (seen.texts.size >= MAX_FOLDED_TEXTS && !this.makeRoom(seen, scriptOrigin)) return;
    const entry: Text = { raw: text, suppressedBy, phase: this.ctx.phase() };
    if (location !== undefined) entry.location = location;
    if (scriptOrigin !== undefined) entry.scriptOrigin = scriptOrigin;
    seen.texts.set(shown, entry);
  }

  /**
   * A full list takes one more text only when it is the app's own and all that are kept are another origin's: whether the
   * finding gates must not depend on which came first. Says whether there is room now.
   */
  private makeRoom(seen: Seen, scriptOrigin: string | undefined): boolean {
    seen.more = true;
    if (scriptOrigin !== undefined || [...seen.texts.values()].some((t) => t.scriptOrigin === undefined)) return false;
    seen.texts.delete(seen.texts.keys().next().value as string);
    return true;
  }

  async setup(page: Page): Promise<void> {
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const url = msg.location().url;
      if (isIgnoredConsoleError(text, url)) return;
      this.record('console.error', text, url || undefined);
    });
    page.on('pageerror', (error) => {
      const text = error.message;
      if (text === 'Script error.' || text === 'Script error') return;
      if (error.stack && EXTENSION_SOURCE.test(/(?:chrome|moz|safari-web)-extension:\/\/\S+/.exec(error.stack)?.[0] ?? '')) return;
      if (/ResizeObserver loop/.test(text)) return;
      // a throw whose top frame is another origin's script is that script's bug, not the app's: reported, never gating
      const origin = topFrameOrigin(error.stack);
      this.record('exception', text, undefined, origin !== undefined && !this.isFirstParty(origin) ? origin : undefined);
    });
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    return [...this.seen.values()].map((seen) => asOneFinding([...seen.texts].map(([shown, text]) => findingOf(seen, shown, text)), seen.more));
  }
}

/** What one text is as a finding: `count` is that of all the texts it is folded with. */
function findingOf({ kind, target, count }: Seen, shown: string, { suppressedBy, phase, location, scriptOrigin }: Text): RawFinding {
  const thirdParty = scriptOrigin !== undefined;
  const finding: RawFinding = {
    checkId: 'console',
    severity: kind === 'exception' && !thirdParty ? 'high' : 'medium',
    gating: suppressedBy === undefined && !thirdParty,
    message: kind === 'exception' ? `Uncaught exception: ${shown}` : `console.error: ${shown}`,
    target,
    details: { count, phase, ...(location ? { location } : {}), ...(scriptOrigin ? { scriptOrigin } : {}) },
  };
  if (suppressedBy) finding.suppressedBy = suppressedBy;
  return finding;
}

export const consoleCheck: CheckPlugin = {
  id: 'console',
  listener: true,
  create: (ctx) => new ConsoleSession(ctx),
};
