import type { Evidence, Report } from '@smokejumper/core';
import type { Level } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import { COPY } from './copy';
import { THEME } from './theme';

export type FlagLetter = 'C' | 'H' | 'L' | 'B';

/** A square flag box; its meaning is text for a screen reader, so the letter alone never carries it. */
export function flagBox(letter: FlagLetter, meaning: string): string {
  return `<span class="flag flag-${letter.toLowerCase()}" title="${e(meaning)}"><span aria-hidden="true">${letter}</span><span class="vh">${e(meaning)}</span></span>`;
}

/**
 * A titled panel. The hint is required (Fable F31): a `<p data-part="hint">` between the heading and the body that says what the
 * panel is for. The note, when given, sits in a `<span>` of the heading.
 */
export function panel(title: string, body: string, opts: { hint: string; note?: string }): string {
  const id = `h-${e(title.toLowerCase().replace(/\W+/g, '-'))}`;
  const heading = opts.note === undefined ? e(title) : `${e(title)} <span>${e(opts.note)}</span>`;
  return `<section aria-labelledby="${id}"><h2 id="${id}">${heading}</h2><p data-part="hint">${e(opts.hint)}</p>${body}</section>`;
}

/** The mark of a level: a shape that differs per level, so it reads without colour, and the level's word. */
export function levelChip(level: Level): string {
  return `<span data-level="${level}"><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(THEME.icons[level])}"/></svg>${e(COPY.level[level])}</span>`;
}

/**
 * The mark of a route's criticality (D336): its own shape and word, never the Must fix colour. Only `high` and `low` get one;
 * `normal`, and a route with no spec, read the same and show nothing.
 */
export function criticalityChip(criticality: 'high' | 'normal' | 'low'): string {
  if (criticality === 'normal') return '';
  const icon = criticality === 'high' ? THEME.icons.critHigh : THEME.icons.critLow;
  return `<span data-criticality="${criticality}"><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(icon)}"/></svg>${e(COPY.specs.criticality[criticality])}</span>`;
}

/** A table that scrolls sideways inside its own box, so a phone's page never does. */
export function scrollTable(label: string, table: string): string {
  return `<div class="scroll" role="region" aria-label="${e(label)}" tabindex="0">${table}</div>`;
}

/**
 * A plain path inside the run folder: not empty, no scheme or drive (`:`), no root (`/`), no backslash and no `..` segment,
 * and well-formed text (half of a surrogate pair cannot be written into a link: `encodeURI` throws).
 * A stored report is input, so only such a path becomes a link.
 */
export function isRunPath(path: string | undefined): path is string {
  if (path === undefined || path === '' || path.includes(':') || path.startsWith('/') || path.includes('\\')) return false;
  return !/\p{Surrogate}/u.test(path) && !path.split('/').includes('..');
}

/** Letters, digits and `/ . _ - @`, and no dash first: a path that a shell reads as one word that is no option, no glob, no substitution. */
const COMMAND_PATH = /^[A-Za-z0-9/._@][A-Za-z0-9/._@-]*$/;

/**
 * Links to the evidence files; `showTraceHint` adds the command that opens a trace. A path outside the run gets no link, and a path
 * of anything but plain characters gets no command: the command is pasted into a shell, and a stored report is input.
 */
export function evidenceLinks(ev: Evidence, showTraceHint = true, fullPage?: string): string {
  const links: string[] = [];
  if (isRunPath(ev.screenshot)) links.push(`<a href="${relativeHref(ev.screenshot)}">screenshot</a>`);
  if (isRunPath(fullPage)) links.push(`<a href="${relativeHref(fullPage)}">full page</a>`);
  if (isRunPath(ev.trace)) links.push(`<a href="${relativeHref(ev.trace)}">trace</a>`);
  if (isRunPath(ev.requestLog)) links.push(`<a href="${relativeHref(ev.requestLog)}">all requests (JSON file)</a>`);
  if (ev.specFile) links.push(`<code>${e(ev.specFile)}${ev.specLine ? `:${e(ev.specLine)}` : ''}</code>`);
  // the trace path is relative to the run folder, so the command only works from there
  const hint = isRunPath(ev.trace) && COMMAND_PATH.test(ev.trace) && showTraceHint ? `<br><span class="muted">From the run folder (the one that holds report.html):</span><br><code>npx playwright show-trace ${e(ev.trace)}</code>` : '';
  return (links.join(' · ') || '<span class="muted">none</span>') + hint;
}

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * 1024;

/** Below 1000: `120 ms`; else one decimal of seconds: `1.4 s`. */
export function fmtMs(ms: number): string {
  const whole = Math.round(ms);
  return whole < MS_PER_SECOND ? `${whole} ms` : `${(ms / MS_PER_SECOND).toFixed(1)} s`;
}

/** Below 1 MB: whole KB, `412 KB`; else one decimal of MB: `1.1 MB` (1 KB is 1,024 bytes). */
export function fmtBytes(bytes: number): string {
  return bytes < BYTES_PER_MB ? `${Math.round(bytes / BYTES_PER_KB)} KB` : `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}

const DECIMALS = 2;

/** A number with at most two decimals and no trailing zeros. */
const plain = (n: number): string => String(Number(n.toFixed(DECIMALS)));

/** A value in the unit its finding names: `bytes` and `ms` as everywhere on the page, `percent` `61 %`, `ratio` `2.6x`, `px` `1200 px`, `count` and `score` bare. */
export function fmtUnit(unit: unknown, n: number): string {
  switch (unit) {
    case 'bytes':
      return fmtBytes(n);
    case 'ms':
      return fmtMs(n);
    case 'percent':
      return `${plain(n)} %`;
    case 'ratio':
      return `${plain(n)}x`;
    case 'px':
      return `${plain(n)} px`;
    default:
      return plain(n);
  }
}

/** `900 ms`, `48 s`, `1m 48s`: whole seconds, rounded down. */
export function fmtDuration(ms: number): string {
  if (ms < MS_PER_SECOND) return `${Math.round(ms)} ms`;
  const seconds = Math.floor(ms / MS_PER_SECOND);
  return seconds < SECONDS_PER_MINUTE ? `${seconds} s` : `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${seconds % SECONDS_PER_MINUTE}s`;
}

const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\.\d+)?Z$/;

/** `2026-12-03T12:00:00.000Z` gives `2026-12-03 12:00 UTC`; any other text is returned as it is. */
export function fmtCollected(iso: string): string {
  const m = ISO_INSTANT.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

/** `<runName>/<id>`, or `<id>` for a run without a name (a 0.1.0 report). */
export function runRef(report: Report): string {
  const name = report.run.runName;
  return name === undefined || name === null || name === '' ? report.run.id : `${name}/${report.run.id}`;
}

/** The verdict of the run by its exit code: 1 fails, 2 and 3 are incomplete, anything else passes. */
export function verdictOf(report: Report): { label: 'PASS' | 'FAIL' | 'INCOMPLETE'; cls: 'pass' | 'fail' | 'incomplete' } {
  switch (report.summary.exitCode) {
    case 1:
      return { label: 'FAIL', cls: 'fail' };
    case 2:
    case 3:
      return { label: 'INCOMPLETE', cls: 'incomplete' };
    default:
      return { label: 'PASS', cls: 'pass' };
  }
}
