/**
 * One comparison of the Compare tab: the run it is against, the notes that say what may not compare, one sentence with the result,
 * what failed now and did not then, new, fixed, slower and faster, the counts, what was not checked, and the settings that differ.
 * Without the script every comparison is on the page one under another, each under its own heading; the script shows the chosen one.
 * Every text is a report's text and is escaped; a command holds a run reference only when it matches the pattern of one.
 */
import { RUN_ID_PATTERN, RUN_NAME_PATTERN } from '@smokejumper/core';
import { lostNote } from '../coverage-lost';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { coverageSection, coverageWarning, settingEntries } from './compare-coverage';
import { cut, pageList, problemList, sizeOf, type ListEnv } from './compare-lists';
import { COMPARE_CONFIG_MAX, type CompareNote, type ComparedRun } from './extras';
import { fmtCollected, runRef, verdictOf } from './parts';

/** the parts of a reference that has a name: `name/id` */
const NAMED_REF_PARTS = 2;

/** Whether `ref` is a run reference: an id, or a name and an id. */
export function isRunRef(ref: string): boolean {
  const parts = ref.split('/');
  const [first, second] = parts;
  if (parts.length === 1) return first !== undefined && RUN_ID_PATTERN.test(first);
  return parts.length === NAMED_REF_PARTS && first !== undefined && second !== undefined && RUN_NAME_PATTERN.test(first) && RUN_ID_PATTERN.test(second);
}

/** The command that makes this comparison again; a reference that does not match its pattern is left out, and the plain command stays. */
export function commandFor(thisRef: string, otherRef: string): string {
  return isRunRef(thisRef) && isRunRef(otherRef) ? COPY.compare.commandWith(thisRef, otherRef) : COPY.compare.command;
}

/** The sentence of a note: it says what the difference means for the reader. */
function noteSentence(note: Exclude<CompareNote, 'tool-version'>, run: ComparedRun, ctx: PageCtx): string {
  const { run: now } = ctx.report;
  if (note === 'viewports' && run.sizes !== undefined) return COPY.compare.sizes.note(run.sizes);
  const text = COPY.compare.note[note];
  if (typeof text === 'string') return text;
  if (note === 'base-url') return text(run.baseURL, now.baseURL ?? COPY.shell.scannedNone);
  return text(run.command, now.command ?? now.mode);
}

function meta(run: ComparedRun): string {
  const m = COPY.compare.meta;
  const row = (term: string, value: string): string => `<div><dt>${e(term)}</dt><dd>${value}</dd></div>`;
  const commit = run.commit === undefined ? '' : row(m.commit, `<code>${e(COPY.compare.commitOn(run.commit.slice(0, 7), run.branch))}</code>`);
  return `<dl class="cmp-meta">${row(m.made, e(fmtCollected(run.startedAt)))}${row(m.result, e(COPY.compare.verdict[run.verdict]))}${row(m.command, e(run.command))}${row(m.address, e(run.baseURL))}${commit}${row(m.picked, e(COPY.compare.how[run.how]))}</dl>`;
}

/** The counts that are not zero; with none, nothing (no heading of an empty block). */
function counts(run: ComparedRun): string {
  const c = COPY.compare.counts;
  const row = (word: { term: string; means: string }, n: number): string => (n === 0 ? '' : `<div><dt>${e(word.term)}</dt><dd><b class="fig">${e(n)}</b> <span class="muted">${e(word.means)}</span></dd></div>`);
  const rows = [row(c.still, run.still), row(c.nowIgnored, run.nowIgnored), row(c.unseen, run.unseen), row(c.notCompared, run.notCompared)].join('');
  return rows === '' ? '' : `<h3>${e(c.heading)}</h3><dl class="cmp-counts" data-part="cmp-counts">${rows}</dl>`;
}

/** Whether what was asked differs, or cannot be told: something is less or left out, or a run did not record its specs (D419). */
function askedLessOrUnknown({ coverage }: ComparedRun): boolean {
  if (coverage === undefined) return false;
  return coverage.totals.less > 0 || coverage.totals.narrowed > 0 || !coverage.specsRecorded.then || !coverage.specsRecorded.now;
}

/** Whether a note, a cut list or the coverage says that the two runs may differ in what they looked at: then "this run looked at everything" is not said. The tool changing is not about that. */
const mayHaveLookedAtLess = (run: ComparedRun): boolean => run.notCompared > 0 || askedLessOrUnknown(run) || run.notes.some((note) => note !== 'tool-version');

function notChecked(run: ComparedRun): string {
  const w = COPY.compare.notChecked;
  const n = run.notChecked;
  const items = [
    n.pages > 0 ? w.pages(n.pages) : '',
    n.widths > 0 ? w.widths(n.widths) : '',
    n.checks > 0 ? w.checks(n.checks) : '',
    n.flows > 0 ? w.flows(n.flows) : '',
    n.rules > 0 ? w.rules(n.rules) : '',
    n.cut > 0 ? w.cut(n.cut) : '',
    n.problems > 0 ? w.problems(n.problems) : '',
  ].filter((item) => item !== '');
  if (items.length === 0 && mayHaveLookedAtLess(run)) return '';
  const body = items.length === 0 ? `<p data-cmp-empty="not-checked">${e(w.none)}</p>` : `<ul data-part="cmp-not-checked">${items.map((item) => `<li>${e(item)}</li>`).join('')}</ul>`;
  return `<h3>${e(w.heading)}</h3>${body}`;
}

function settings(run: ComparedRun): string {
  const c = COPY.compare.config;
  const head = `<h3>${e(c.heading)}</h3>`;
  if (run.config === null) return `${head}<p data-cmp-empty="config-unknown">${e(c.unknown)}</p>`;
  const rows = run.config.rows.slice(0, COMPARE_CONFIG_MAX);
  const total = Math.max(run.config.total, rows.length);
  if (total === 0) return `${head}<p data-cmp-empty="config">${e(c.none)}</p>`;
  const items = rows.map((r) => `<li data-setting="${e(r.key)}"><code class="cmp-key">${e(cut(r.key))}</code> <span class="muted">${e(c.then)}</span> <code>${e(cut(r.then))}</code> <span class="muted">${e(c.now)}</span> <code>${e(cut(r.now))}</code>${settingEntries(r.added, r.removed)}</li>`);
  const more = total > rows.length ? `<p class="muted">${e(c.more(total - rows.length))}</p>` : '';
  return `${head}<ul class="cmp-config" data-part="cmp-config">${items.join('')}</ul>${more}`;
}

/**
 * The lists stand under one heading; with a change of tool version it says that the tool changed. An empty list is left out, and one
 * closing sentence names what was looked for and is empty. With no list at all the result sentence says so, and the section is left
 * out too, unless the tool changed (that is news of its own) or the transfer was not compared (a line that belongs to the page lists).
 */
function lists(run: ComparedRun, ctx: PageCtx, env: ListEnv, at: number): string {
  const toolChanged = run.notes.includes('tool-version');
  const heading = toolChanged ? COPY.compare.lists.headingTool(run.toolVersion, ctx.report.tool.version) : COPY.compare.lists.heading;
  const kinds = [['gating', run.nowGating], ['fresh', run.fresh], ['fixed', run.fixed], ['slower', run.slower], ['faster', run.faster]] as const;
  const body = [problemList('gating', run.nowGating, env), problemList('fresh', run.fresh, env), problemList('fixed', run.fixed, env), pageList('slower', run.slower, env), pageList('faster', run.faster, env)].join('');
  const empty = kinds.filter(([, list]) => sizeOf(list) === 0).map(([kind]) => kind);
  const shown = empty.length < kinds.length;
  const closing = shown && empty.length > 0 ? `<p class="muted" data-part="cmp-nothing-else">${e(COPY.compare.lists.nothingElse(empty))}</p>` : '';
  const transfer = run.transferCompared ? '' : `<p class="muted" data-part="cmp-transfer">${e(COPY.compare.page.transferNotCompared)}</p>`;
  if (!shown && !toolChanged && transfer === '') return '';
  return `<section data-part="cmp-lists"${toolChanged ? ' data-tool-changed' : ''} aria-labelledby="cmp-l-${at}"><h3 id="cmp-l-${at}">${e(heading)}</h3>${body}${closing}${transfer}</section>`;
}

/** The number the tab strip shows for this comparison: the new problems against this run. */
export const newCount = (run: ComparedRun): number => Math.max(run.fresh.total, run.fresh.rows.length);

/** What stands behind the result sentence when a failing problem went without being fixed; `''` for none. */
function notFixed({ coverage }: ComparedRun): string {
  if (coverage === undefined || coverage.softened.total === 0) return '';
  return ` ${lostNote(coverage) ?? COPY.compare.notFixed(coverage.softened.total)}`;
}

/** The neutral line that names a failed earlier run (D423); `''` for none. */
function failedBefore({ failedBefore: failed }: ComparedRun): string {
  return failed === undefined ? '' : `<p class="cmp-notes" data-part="cmp-failed-run">${e(`Run ${failed.ref} ${failed.what}.`)}</p>`;
}

/** `charts` is the block of before-and-now charts of this comparison, above the lists that hold the same numbers; `''` for none. `lines`: how many spec lines it may draw. */
export function comparedRun(run: ComparedRun, at: number, ctx: PageCtx, env: ListEnv, charts = '', lines = 0): string {
  const sentence = COPY.compare.result({
    fresh: newCount(run),
    gating: Math.max(run.nowGating.total, run.nowGating.rows.length),
    fixed: Math.max(run.fixed.total, run.fixed.rows.length),
    slower: Math.max(run.slower.total, run.slower.rows.length),
    faster: Math.max(run.faster.total, run.faster.rows.length),
  });
  // the change of tool is said in the heading of the lists, not here
  const sentences = run.notes.filter((n): n is Exclude<CompareNote, 'tool-version'> => n !== 'tool-version');
  const notes = sentences.length === 0 ? '' : `<ul class="cmp-notes" data-part="cmp-notes">${sentences.map((n) => `<li data-note="${e(n)}">${e(noteSentence(n, run, ctx))}</li>`).join('')}</ul>`;
  const command = `<p class="muted" data-part="cmp-command">${e(COPY.compare.repeatRun)} <code>${e(commandFor(runRef(ctx.report), run.ref))}</code></p>`;
  const warning = coverageWarning(run, at, verdictOf(ctx.report).label);
  const result = `${warning}<p class="cmp-result" data-part="cmp-result">${e(`${sentence}${notFixed(run)}`)}</p>${failedBefore(run)}`;
  const checked = `${coverageSection(run, at, env, lines)}${notChecked(run)}`;
  return `<section class="cmp-run" data-compare-run="${e(run.ref)}" data-count-label="${e(COPY.compare.tabCount(newCount(run)))}" data-count-name="${e(COPY.compare.tabName(newCount(run)))}" aria-labelledby="cmp-h-${at}"><h2 id="cmp-h-${at}">${e(COPY.compare.runTitle(run.ref))}</h2>${meta(run)}${notes}${result}${charts}${lists(run, ctx, env, at)}${counts(run)}${checked}${settings(run)}${command}</section>`;
}
