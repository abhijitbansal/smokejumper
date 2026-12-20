import type { RunEvent } from '@smokejumper/core';
import { plainLine } from '../text';
import { fitLine } from './lines';
import type { Style } from './style';

/** What the live area shows of a run: the counters of the events, and the passes now running. */
export interface LiveState {
  startedAtMs: number;
  finished: number;
  scheduled: number;
  /** a crawl schedules a round of passes at a time, so its estimate is for the round */
  crawl: boolean;
  running: Array<{ label: string; startedAtMs: number }>;
}

export const LIVE_BAR_WIDTH = 20;
export const LIVE_MAX_RUNNING = 4;
/** The estimate needs this many finished passes: fewer would be a guess from one or two. */
const MIN_FINISHED_FOR_ESTIMATE = 3;

export const EMPTY_LIVE = (startedAtMs: number, crawl: boolean): LiveState => ({ startedAtMs, finished: 0, scheduled: 0, crawl, running: [] });

/** The state after `event`: a new object, the given one is never changed. `nowMs` is when a pass started. */
export function reduceLive(state: LiveState, event: RunEvent, nowMs: number): LiveState {
  switch (event.type) {
    case 'round':
      return { ...state, running: [...state.running] };
    case 'pass-start':
      return { ...state, scheduled: event.scheduled, running: [...state.running, { label: event.label, startedAtMs: nowMs }] };
    case 'pass-end': {
      const at = state.running.findIndex((pass) => pass.label === event.label);
      // a pass skipped for the time budget never started
      const running = at < 0 ? [...state.running] : state.running.filter((_, i) => i !== at);
      return { ...state, finished: event.finished, scheduled: event.scheduled, running };
    }
  }
}

/** `m:ss` of a count of seconds. */
function minutes(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function bar(finished: number, scheduled: number, style: Style): string {
  const full = scheduled > 0 ? Math.min(LIVE_BAR_WIDTH, Math.floor((LIVE_BAR_WIDTH * finished) / scheduled)) : 0;
  return style.glyph.barFull.repeat(full) + style.glyph.barEmpty.repeat(LIVE_BAR_WIDTH - full);
}

function estimate(state: LiveState, elapsedMs: number): string {
  if (state.finished < MIN_FINISHED_FOR_ESTIMATE || state.finished >= state.scheduled) return '';
  const leftMs = (elapsedMs / state.finished) * (state.scheduled - state.finished);
  return `  ~${minutes(Math.round(leftMs / 1000))} left${state.crawl ? ' in this round' : ''}`;
}

/** The lines of the area: a spinner, a bar and the counts, then the passes now running (the longest first). Each is cut to the terminal's width now. */
export function renderLive(state: LiveState, nowMs: number, frame: number, style: Style): string[] {
  const elapsedMs = Math.max(0, nowMs - state.startedAtMs);
  const spinner = style.glyph.spinner[frame % style.glyph.spinner.length] as string;
  const head = `${spinner} [${bar(state.finished, state.scheduled, style)}] ${state.finished}/${state.scheduled}  ${minutes(elapsedMs / 1000)} elapsed${estimate(state, elapsedMs)}`;
  const byAge = [...state.running].sort((a, b) => a.startedAtMs - b.startedAtMs);
  const lines = byAge.slice(0, LIVE_MAX_RUNNING).map((pass) => {
    const seconds = (Math.max(0, nowMs - pass.startedAtMs) / 1000).toFixed(1);
    return style.tone('dim', fitLine(`  ${style.glyph.run} ${plainLine(pass.label)}  ${seconds}s`, style));
  });
  const more = byAge.length - LIVE_MAX_RUNNING;
  if (more > 0) lines.push(style.tone('dim', fitLine(`  ${style.mode.unicode ? '…' : '...'} and ${more} more`, style)));
  return [fitLine(head, style), ...lines];
}

/** The line a finished pass leaves above the area. */
export function renderPassLine(event: Extract<RunEvent, { type: 'pass-end' }>, style: Style): string {
  const label = plainLine(event.label);
  const seconds = `${(event.durationMs / 1000).toFixed(1)}s`;
  const findings = `${event.findings} ${event.findings === 1 ? 'finding' : 'findings'}`;
  const { glyph } = style;
  switch (event.outcome) {
    case 'ok':
      return style.tone('ok', fitLine(`${glyph.ok} ${label}  ${findings}  ${seconds}`, style));
    case 'findings':
      return style.tone('warn', fitLine(`${glyph.warn} ${label}  ${findings}  ${seconds}`, style));
    case 'not-loaded':
      return style.tone('fail', fitLine(`${glyph.fail} ${label}  did not load  ${seconds}`, style));
    case 'skipped':
      return style.tone('dim', fitLine(`${glyph.skip} ${label}  skipped (time budget)`, style));
  }
}
