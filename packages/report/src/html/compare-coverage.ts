/**
 * What a comparison says of what was checked (D419): the marked block above the result sentence, the section with the changes by
 * effect, the problems that no longer fail the run or are ignored now, and the specs that differ, each in an expander that is open,
 * so that it is read with no script and printed. The words are `coverage-words`, shared with the terminal and the Markdown. Every
 * text is a report's text and is escaped, and every list is cut here too, as in `compare-lists`.
 */
import { changeGroups, coverageHeadline, isUnheld, SIGN_WORDS, softenedWords, specLineWords, specsNote, specTitle, type CoverageVerdict } from '../coverage-words';
import { escapeHtml as e } from '../escape';
import { visible } from './shown';
import { COPY } from './copy';
import { cut, type ListEnv } from './compare-lists';
import {
  COMPARE_LIST_MAX, COVERAGE_CHANGES_MAX, COVERAGE_LINES_MAX, COVERAGE_NAMES_MAX, COVERAGE_SPECS_MAX,
  type ComparedRun, type CompareProblem, type CoverageDiff, type SpecDiff, type SpecLine,
} from './extras';
import { levelChip } from './parts';

/** The most spec lines of all comparisons of one page: every comparison is on the page, and one alone may hold 1,200. */
export const COVERAGE_PAGE_LINES_MAX = 2000;
/** The longest entry of a setting that is listed; an entry is a glob, a rule or an address. */
const ENTRY_MAX = 100;

const coverId = (at: number): string => `cmp-cov-${at}`;
const muted = (text: string): string => `<p class="muted">${e(text)}</p>`;

const linesOf = (spec: SpecDiff): SpecLine[] => spec.lines.slice(0, COVERAGE_LINES_MAX);
const wantedLines = (run: ComparedRun): number => (run.coverage?.specs ?? []).slice(0, COVERAGE_SPECS_MAX).reduce((sum, spec) => sum + linesOf(spec).length, 0);

/** How many spec lines each comparison draws: the one that shows first takes what it needs, the others share the rest in page order. */
export function lineShares(runs: readonly ComparedRun[], chosen: ComparedRun): number[] {
  let left = COVERAGE_PAGE_LINES_MAX;
  const take = (run: ComparedRun): number => {
    const got = Math.min(wantedLines(run), left);
    left -= got;
    return got;
  };
  const first = take(chosen);
  return runs.map((run) => (run === chosen ? first : take(run)));
}

/** The marked block above the result sentence, or `''` when there is nothing to warn of. */
export function coverageWarning(run: ComparedRun, at: number, now: CoverageVerdict): string {
  const headline = coverageHeadline(run.coverage, run.verdict, now);
  if (headline === null) return '';
  const link = `<p><a href="#${coverId(at)}">${e(COPY.compare.coverage.see)}</a></p>`;
  const detail = headline.detail === '' ? '' : `<p>${e(headline.detail)}</p>`;
  return `<div class="cmp-warn" data-part="cmp-warn"><p class="cmp-warn-lead">${e(headline.lead)}</p>${detail}${link}</div>`;
}

/** The line beside the verdict of the Overview, for the comparison the page opens on. */
export function coverageLine(run: ComparedRun | undefined, now: CoverageVerdict): string {
  const headline = run === undefined ? null : coverageHeadline(run.coverage, run.verdict, now);
  if (headline === null) return '';
  return `<p class="cov-line" data-part="cov-line">${e(headline.lead)} <a href="#compare">${e(COPY.compare.coverage.seeShort)}</a></p>`;
}

function changes(coverage: CoverageDiff): string {
  const groups = changeGroups({ ...coverage, changes: coverage.changes.slice(0, COVERAGE_CHANGES_MAX) });
  return groups
    .map(({ effect, title, lines, more }) => {
      const items = lines.map((line) => `<li data-change>${e(line)}</li>`).join('');
      return `<h4>${e(title)}</h4><ul class="cmp-cov-list" data-cov="${e(effect)}">${items}</ul>${more > 0 ? muted(COPY.compare.coverage.moreChanges(more)) : ''}`;
    })
    .join('');
}

function problemRow(kind: 'softened' | 'ignored-now', p: CompareProblem, why: string, env: ListEnv): string {
  const card = p.id === undefined ? undefined : env.cards.get(p.id);
  const message = e(cut(visible(p.message)));
  const text = card === undefined ? message : `<a href="#finding-${e(card)}">${message}</a>`;
  const others = p.moreRoutes ?? Math.max(0, p.routes - 1);
  const id = kind === 'softened' && p.id !== undefined ? ` <code>${e(cut(p.id))}</code>` : '';
  const where = `<code>${e(cut(p.route))}</code>${others > 0 ? ` ${e(COPY.compare.moreRoutes(others))}` : ''}${id}`;
  return `<li data-cmp-row="${kind}" data-cmp-level="${e(p.level)}">${levelChip(p.level)} <span class="cmp-text">${text}</span> <span class="muted">${where}</span>${why === '' ? '' : ` <span class="muted">${e(why)}</span>`}</li>`;
}

function titledRows(kind: 'softened' | 'ignored-now', title: (n: number) => string, total: number, rows: readonly string[]): string {
  const all = Math.max(total, rows.length);
  if (all === 0) return '';
  const more = all - rows.length;
  return `<h4>${e(title(all))}</h4><ul class="cmp-list" data-cmp-list="${kind}">${rows.join('')}</ul>${more > 0 ? muted(COPY.compare.lists.more(more)) : ''}`;
}

function problems({ softened, ignoredNow }: CoverageDiff, env: ListEnv): string {
  const c = COPY.compare.coverage;
  const soft = softened.rows.slice(0, COMPARE_LIST_MAX).map((p) => problemRow('softened', p, softenedWords(p.because), env));
  const ignored = ignoredNow.rows.slice(0, COMPARE_LIST_MAX).map((p) => problemRow('ignored-now', p, '', env));
  return `${titledRows('softened', c.softened, softened.total, soft)}${titledRows('ignored-now', c.ignoredNow, ignoredNow.total, ignored)}`;
}

/** A sign is a character to the eye and a word to a screen reader. */
const specLine = (line: SpecLine): string =>
  `<li data-sign="${line.sign === '+' ? '+' : '-'}"><span class="cmp-sign" aria-hidden="true">${line.sign === '+' ? '+' : '-'}</span><span class="vh">${e(SIGN_WORDS[line.sign === '+' ? '+' : '-'])}: </span><span class="cmp-line-text">${e(specLineWords(line))}</span></li>`;

function specBlock(spec: SpecDiff, lines: readonly SpecLine[]): string {
  const c = COPY.compare.coverage;
  const left = spec.lines.length + spec.more - lines.length;
  const unheld = spec.notStored === true ? muted(c.notStored) : isUnheld(spec) ? muted(c.unheld) : '';
  const list = lines.length === 0 ? '' : `<ul class="cmp-lines">${lines.map(specLine).join('')}</ul>`;
  return `<details class="cmp-spec" data-spec="${e(cut(spec.id))}" open><summary>${e(specTitle(spec))}</summary>${unheld}${list}${left > 0 ? muted(c.moreLines(left)) : ''}</details>`;
}

function specs({ specs: all, specsTotal }: CoverageDiff, share: number): string {
  const c = COPY.compare.coverage;
  const shown = all.slice(0, COVERAGE_SPECS_MAX);
  const total = Math.max(specsTotal, all.length);
  if (total === 0) return '';
  let left = share;
  const blocks = shown.map((spec) => {
    const lines = linesOf(spec).slice(0, left);
    left -= lines.length;
    return specBlock(spec, lines);
  });
  const more = total - shown.length;
  return `<h4>${e(c.specs(total))}</h4>${blocks.join('')}${more > 0 ? muted(c.moreSpecs(more)) : ''}`;
}

/** The section "What changed in what was checked", or `''` when there is nothing to say; `share` is how many spec lines it may draw. */
export function coverageSection(run: ComparedRun, at: number, env: ListEnv, share: number): string {
  const { coverage } = run;
  if (coverage === undefined) return '';
  const note = specsNote(coverage);
  const body = `${changes(coverage)}${problems(coverage, env)}${specs(coverage, share)}`;
  if (note === null && body === '') return '';
  const said = note === null ? '' : `<p class="muted" data-part="cmp-specs-note">${e(note)}</p>`;
  return `<section data-part="cmp-coverage" id="${coverId(at)}" aria-labelledby="cmp-c-${at}"><h3 id="cmp-c-${at}">${e(COPY.compare.coverage.heading)}</h3>${said}${body}</section>`;
}

/** The entries of a setting that is a list, under its row: the first of them, each cut, and how many more. */
export function settingEntries(added: readonly string[] | undefined, removed: readonly string[] | undefined): string {
  const one = (label: string, entries: readonly string[] | undefined): string => {
    if (entries === undefined || entries.length === 0) return '';
    const shown = entries.slice(0, COVERAGE_NAMES_MAX).map((entry) => `<code>${e(cut(entry, ENTRY_MAX))}</code>`);
    const more = entries.length - shown.length;
    return ` <p class="cmp-entries" data-part="cmp-entries"><span class="muted">${e(label)}:</span> ${shown.join(', ')}${more > 0 ? ` ${e(COPY.compare.coverage.andMore(more))}` : ''}</p>`;
  };
  return `${one(SIGN_WORDS['+'], added)}${one(SIGN_WORDS['-'], removed)}`;
}
