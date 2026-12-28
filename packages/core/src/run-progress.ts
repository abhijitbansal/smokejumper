import { isHashPage } from './hash-page';
import { redactText } from './redact';
import { STALL_WARNING_PREFIX } from './pass-warnings';
import type { RunSession } from './run-session';
import type { RunEvent } from './types';

// Progress: one `deps.log.info` line per finished pass, numbered out of the passes scheduled so far (a crawl adds
// a round of passes at a time). A pass's warnings stream through `deps.log.debug`, so `--verbose` shows them as
// they happen; the warning of a stalled page goes through `deps.log.warn`.

export interface PassId {
  label: string;
  route: string;
  /** Redacted. */
  url: string;
  width: number;
  kind: 'page' | 'flows';
}

// Beside each line, `deps.onEvent` gets a typed event (D341). The strings stay the log's own; a listener that throws is ignored.
export function emit(s: RunSession, event: RunEvent): void {
  try {
    s.deps.onEvent?.(event);
  } catch {
    // a listener never stops a run
  }
}

export function startPass(s: RunSession, pass: PassId): void {
  emit(s, { type: 'pass-start', ...pass, scheduled: s.scheduled });
}

export function reportProgress(
  s: RunSession,
  pass: PassId,
  outcome: { findings: Array<{ checkId: string }>; warnings: string[]; startedAt: number } | 'skipped',
): void {
  const { label } = pass;
  s.finished++;
  const { finished, scheduled } = s;
  const counter = `[${finished}/${scheduled}] ${label}`;
  if (outcome === 'skipped') {
    s.deps.log.info(`${counter} skipped (time budget)`);
    emit(s, { type: 'pass-end', ...pass, outcome: 'skipped', findings: 0, durationMs: 0, finished, scheduled });
    return;
  }
  // a page that stalled makes the run exit 3: its warning shows without `--verbose` (D291)
  for (const w of outcome.warnings) {
    if (w.startsWith(STALL_WARNING_PREFIX)) s.deps.log.warn(`${label}: ${w}`);
    else s.deps.log.debug(`${label}: ${w}`);
  }
  const count = outcome.findings.length;
  const elapsed = Date.now() - outcome.startedAt;
  s.deps.log.info(`${counter} ${count} ${count === 1 ? 'finding' : 'findings'} ${(elapsed / 1000).toFixed(1)}s`);
  const passOutcome = outcome.findings.some((f) => f.checkId === 'page') ? 'not-loaded' : count > 0 ? 'findings' : 'ok';
  emit(s, { type: 'pass-end', ...pass, outcome: passOutcome, findings: count, durationMs: elapsed, finished, scheduled });
}

/**
 * The page of a pass in a progress line. A crawl visits `/p/1` and `/p/2` of one route `/p/:id`, so there it names the
 * path and query when they differ from the route; a run keeps the route. Redacted like every URL in the report (D178).
 */
export function passLabel(s: RunSession, job: { route: string; url: string; width: number; colorScheme?: 'dark' }): string {
  const at = `@${job.width}${job.colorScheme ? ` ${job.colorScheme}` : ''}`;
  if (s.plan.mode !== 'crawl') return `${job.route}${at}`;
  const url = new URL(job.url);
  return `${redactText(url.pathname + url.search + (isHashPage(url) ? url.hash : ''))}${at}`;
}
