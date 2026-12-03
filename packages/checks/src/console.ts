import type { Page } from 'playwright';
import { matchesTextPattern, type Suppression } from '@smokejumper/spec';
import { normalizeMessage, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';

const EXTENSION_SOURCE = /^(chrome|moz|safari-web)-extension:\/\//;

interface Seen {
  kind: 'console.error' | 'exception';
  text: string;
  phase: string;
  count: number;
  location?: string;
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

  private record(kind: Seen['kind'], text: string, location?: string): void {
    const target = `${kind}:${normalizeMessage(text)}`;
    const existing = this.seen.get(target);
    if (existing) {
      existing.count++;
      return;
    }
    const entry: Seen = { kind, text, phase: this.ctx.phase(), count: 1 };
    if (location !== undefined) entry.location = location;
    this.seen.set(target, entry);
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
      this.record('exception', text);
    });
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    const out: RawFinding[] = [];
    for (const [target, seen] of this.seen) {
      const suppressedBy: Suppression | undefined = this.ctx.suppressions.find((s) =>
        matchesTextPattern(s.pattern, seen.text),
      );
      const text = seen.text.length > 500 ? `${seen.text.slice(0, 500)}...` : seen.text;
      const finding: RawFinding = {
        checkId: 'console',
        severity: seen.kind === 'exception' ? 'high' : 'medium',
        gating: suppressedBy === undefined,
        message: seen.kind === 'exception' ? `Uncaught exception: ${text}` : `console.error: ${text}`,
        target,
        details: { count: seen.count, phase: seen.phase, ...(seen.location ? { location: seen.location } : {}) },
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
