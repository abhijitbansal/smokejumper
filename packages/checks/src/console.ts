import type { Page } from 'playwright';
import { matchesTextPattern, type Suppression } from '@smokejumper/spec';
import { normalizeMessage, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';

/** The most characters of a console message that a finding shows. */
const MAX_MESSAGE_CHARS = 500;

const EXTENSION_SOURCE = /^(chrome|moz|safari-web)-extension:\/\//;

interface Seen {
  kind: 'console.error' | 'exception';
  target: string;
  /** The suppression that matches `text`, and so every text of this entry. */
  suppressedBy: Suppression | undefined;
  text: string;
  phase: string;
  count: number;
  location?: string;
  /** Set while every occurrence had a top stack frame on another origin: the origin of that script. */
  scriptOrigin?: string;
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

  // digits are folded out of a target, so two texts of one target may differ in being suppressed: they are kept apart,
  // and the report lets the unsuppressed one decide
  private record(kind: Seen['kind'], text: string, location?: string, scriptOrigin?: string): void {
    const target = `${kind}:${normalizeMessage(text)}`;
    const known = [this.seen.get(`open ${target}`), this.seen.get(`suppressed ${target}`)].find((entry) => entry?.text === text);
    const suppressedBy = known ? known.suppressedBy : this.ctx.suppressions.find((s) => matchesTextPattern(s.pattern, text));
    const key = `${suppressedBy ? 'suppressed' : 'open'} ${target}`;
    const existing = this.seen.get(key);
    if (existing) {
      existing.count++;
      // one occurrence from the app's own script makes the finding the app's again
      if (scriptOrigin === undefined) delete existing.scriptOrigin;
      return;
    }
    const entry: Seen = { kind, target, suppressedBy, text, phase: this.ctx.phase(), count: 1 };
    if (location !== undefined) entry.location = location;
    if (scriptOrigin !== undefined) entry.scriptOrigin = scriptOrigin;
    this.seen.set(key, entry);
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
    const out: RawFinding[] = [];
    for (const seen of this.seen.values()) {
      const { suppressedBy, target } = seen;
      const text = redactAndCut(seen.text, MAX_MESSAGE_CHARS);
      const thirdParty = seen.scriptOrigin !== undefined;
      const finding: RawFinding = {
        checkId: 'console',
        severity: seen.kind === 'exception' && !thirdParty ? 'high' : 'medium',
        gating: suppressedBy === undefined && !thirdParty,
        message: seen.kind === 'exception' ? `Uncaught exception: ${text}` : `console.error: ${text}`,
        target,
        details: {
          count: seen.count,
          phase: seen.phase,
          ...(seen.location ? { location: seen.location } : {}),
          ...(seen.scriptOrigin ? { scriptOrigin: seen.scriptOrigin } : {}),
        },
      };
      if (suppressedBy) finding.suppressedBy = suppressedBy;
      out.push(finding);
    }
    return out;
  }
}

export const consoleCheck: CheckPlugin = {
  id: 'console',
  listener: true,
  create: (ctx) => new ConsoleSession(ctx),
};
