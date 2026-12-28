/**
 * "How this run was set up", the block of the Overview under the fix list. The facts a reader scans for are always on screen
 * (the config file, the command, the screen sizes, what was left out or ignored, how many settings changed, the code, when,
 * where and by what); one expander holds every setting and the rest (run-setup-body.ts). Every value is text of a report:
 * it is escaped where it is written.
 */
import { countRun, type Report, type RunConfig, type RunScreen } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { fmtCollected, fmtDuration, panel, runRef } from './parts';
import { setupBody } from './run-setup-body';

const SHORT_COMMIT = 7;
const INIT = 'npx smokejumper init';
const PRINT_FLAG = '--print-config';

/** One fact: its name in the markup, its label, its value as markup, and a title. A fact that is not known has no row. */
interface Fact {
  name: string;
  label: string;
  value: string;
  title?: string;
}
const fact = (name: string, label: string, text: string, title?: string): Fact => ({ name, label, value: e(text), ...(title === undefined ? {} : { title }) });

/**
 * The config file, or why none is named. A crawl of another address stores neither the file nor `baseURL`, so only a report
 * that holds `baseURL` and no file can say that there was none, and it says "the defaults" only when no setting changed.
 */
function configFileText(config: RunConfig | undefined): string {
  if (config === undefined) return COPY.setup.configNotRecorded;
  if (config.file !== null) return config.file;
  if (!config.settings.some((s) => s.key === 'baseURL')) return COPY.setup.configNotNamed;
  return config.settings.some((s) => s.state === 'changed') ? COPY.setup.noConfigFile : COPY.setup.noConfigFileDefaults;
}

/** The screen sizes of the run: the names and sizes of `run.screens`, else the widths of the pages. */
function screensHtml(report: Report): string {
  const screens: readonly RunScreen[] = report.run.screens ?? [];
  if (screens.length > 0) return `<ul class="rs-screens">${screens.map((s) => `<li>${e(COPY.sizes.withSize(s))}</li>`).join('')}</ul>`;
  const widths = countRun(report).widths;
  return widths.length === 0 ? '' : e(COPY.setup.widthsOnly(widths));
}

/** The ignored cards of the Findings tab, counted as its fold counts them, with a link that shows them. */
function ignoredHtml(ctx: PageCtx): string {
  const count = ctx.groups.filter((g) => levelOf(g) === 'ignored').length;
  return count === 0 ? e(COPY.setup.word.none) : `<a href="#findings?sup=1">${e(COPY.setup.ignored(count))}</a>`;
}

/** What the run was set up with: the config, the command, the screens, what it left out or ignored, and what changed. */
function setupFacts(ctx: PageCtx): Fact[] {
  const { run } = ctx.report;
  const { label } = COPY.run;
  const list: Fact[] = [fact('config-file', label.configFile, configFileText(run.config)), fact('mode', label.mode, run.command ?? run.mode)];
  const screens = screensHtml(ctx.report);
  if (screens !== '') list.push({ name: 'widths', label: label.widths, value: screens });
  const off = run.looked?.off ?? [];
  if (off.length > 0) list.push(fact('checks-off', label.checksOff, off.join(', ')));
  // a block that only counts links left out by their query (D438) names no route, so it is no "Routes left out" fact
  const globs = run.excluded === undefined ? 0 : run.excluded.patterns.length + (run.excluded.patternCount ?? 0);
  const paths = run.excluded === undefined ? 0 : run.excluded.paths.length + run.excluded.more;
  if (globs + paths > 0) list.push(fact('excluded', label.excluded, COPY.setup.excluded(globs, paths)));
  list.push({ name: 'ignored', label: label.ignored, value: ignoredHtml(ctx) });
  if (run.config !== undefined) list.push(fact('changed', label.changed, COPY.setup.changed(run.config.settings.filter((s) => s.state === 'changed').length)));
  return list;
}

/** The commit, the branch and the state of the working tree; the reason when git could not say; nothing when it was not asked. */
function gitFacts(report: Report): Fact[] {
  const { git } = report.run;
  const { label } = COPY.run;
  if (git === undefined) return [];
  if (git === null) return [fact('git-unknown', label.git, COPY.run.gitUnknown(report.run.gitReason))];
  const state = git.dirty === true ? COPY.setup.uncommitted(git.changedFiles) : git.dirty === false ? COPY.setup.cleanShort : COPY.setup.unchecked;
  return [fact('commit', label.git, `${COPY.run.commit(git.commit.slice(0, SHORT_COMMIT), git.branch)}, ${state}`, git.commit)];
}

/** When the run was made, how long it took, where, on what, and by which smokejumper. */
function runFacts(report: Report): Fact[] {
  const { run } = report;
  const { label } = COPY.run;
  const list = [
    fact('started', label.started, fmtCollected(run.startedAt)),
    fact('duration', label.duration, fmtDuration(run.durationMs)),
    fact('base-url', label.baseUrl, run.baseURL),
  ];
  if (run.crawlAuth !== undefined) list.push(fact('crawl-auth', label.signIn, COPY.run.crawlAuth(run.crawlAuth)));
  if (run.app !== undefined) list.push(fact('app-version', label.app, COPY.run.app(run.app.version, run.app.source)));
  list.push(fact('tool', label.tool, COPY.run.tool(report.tool.version)), fact('run', COPY.shell.runReference, runRef(report)));
  return list;
}

const factRow = (f: Fact): string => `<div data-fact="${f.name}"><dt>${e(f.label)}</dt><dd${f.title === undefined ? '' : ` title="${e(f.title)}"`}>${f.value}</dd></div>`;

/** How to change a setting: the config file by its name when the report has one, and the command that prints every setting. */
function changeLine(config: RunConfig | undefined): string {
  // the flag is one piece: a line may break at its hyphens otherwise
  const command = `<code>${e(INIT)} <span class="rs-flag">${e(PRINT_FLAG)}</span></code>`;
  const file = config?.file ?? null;
  const how = file === null ? e(COPY.setup.changeNoFile) : `${e(COPY.setup.changeFile)} <code>${e(file)}</code>.`;
  return `<p class="rs-change">${how} ${e(COPY.setup.printShows)} ${command}.</p>`;
}

/**
 * The expander, and a second copy of its body that only the printed page shows: a closed `<details>` does not print, and the page
 * must print the setup open with no script (`@media print` in the style swaps the two). Nothing in the second copy has an id.
 */
function expander(ctx: PageCtx): string {
  const { report } = ctx;
  const docs = ctx.extras.settingDocs ?? {};
  const summary = e(COPY.setup.allSummary(report.run.config?.settings.length ?? 0));
  return `<details class="rs-all" data-part="run-setup-all" id="run-setup"><summary>${summary}</summary><div class="rs-body" data-part="run-setup-body">${setupBody(report, docs)}</div></details>
<div class="rs-print" data-part="run-setup-print">${setupBody(report, docs, true)}</div>`;
}

export function runSetup(ctx: PageCtx): string {
  const facts = [...setupFacts(ctx), ...gitFacts(ctx.report), ...runFacts(ctx.report)];
  const body = `<dl class="rs-summary" data-part="run-setup-facts">${facts.map(factRow).join('')}</dl>${changeLine(ctx.report.run.config)}${expander(ctx)}`;
  return `<div data-part="run-setup">${panel(COPY.setup.title, body, { hint: COPY.hint.details })}</div>`;
}
