/**
 * The open body of the Run setup fold: the run, the git status, the settings, the flags and the names of the environment variables.
 * Everything here is text of a report (a hand-edited one may hold any text): each value goes through `escapeHtml` where it is written,
 * and no state is told by a colour: a state is a word.
 */
import type { Report, RunConfig, RunGit } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';
import { runRef } from './parts';

type FileStateWord = keyof typeof COPY.setup.fileState;

const FILE_STATE_OF_CHAR: Readonly<Record<string, FileStateWord>> = {
  M: 'modified', T: 'typeChanged', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', '?': 'untracked', '!': 'ignored', U: 'conflict',
};

/** The word for the two characters of `git status --porcelain`: a conflict first, else the first change that is not a space, else `unknown`. */
export function fileStateWord(status: string): string {
  const conflict = status.includes('U') || status === 'AA' || status === 'DD';
  const char = conflict ? 'U' : status.charAt(0) !== ' ' ? status.charAt(0) : status.charAt(1);
  const word = Object.hasOwn(FILE_STATE_OF_CHAR, char) ? FILE_STATE_OF_CHAR[char] : undefined;
  return COPY.setup.fileState[word ?? 'unknown'];
}

const heading = (text: string): string => `<h2>${e(text)}</h2>`;
const row = (name: string, label: string, value: string): string => `<div data-rs-fact="${name}"><dt>${e(label)}</dt><dd>${value}</dd></div>`;

function runRows(report: Report): string {
  const command = report.run.command ?? report.run.mode;
  return `<dl class="rs-run" data-part="run-setup-run"><div><dt>${e(COPY.shell.runReference)}</dt><dd><code>${e(runRef(report))}</code></dd></div><div><dt>${e(COPY.shell.command)}</dt><dd>${e(command)}</dd></div></dl>`;
}

/** The uncommitted files: each with its two status characters and a word, then how many more there were. Empty when the report names none. */
function fileList(git: RunGit): string {
  const files = git.files ?? [];
  const items = files.map(
    (f) => `<li data-status="${e(f.status)}"><span class="rs-st"><code class="rs-code">${e(f.status)}</code> ${e(fileStateWord(f.status))}</span> <code class="rs-path">${e(f.path)}</code></li>`,
  );
  const more = git.moreFiles !== undefined && git.moreFiles >= 1 ? `<li data-part="run-setup-more">${e(COPY.setup.more(git.moreFiles))}</li>` : '';
  return items.length + more.length === 0 ? '' : `<ul class="rs-files" data-part="run-setup-files">${items.join('')}${more}</ul>`;
}

/** What the report says of the uncommitted changes: the sentence of the old Run details row, or "clean". */
function dirtySentence(report: Report, git: RunGit): string {
  if (git.dirty === true) return COPY.run.dirty(git.changedFiles);
  return git.dirty === false ? COPY.setup.clean : COPY.run.dirtyUnknown(report.run.gitReason);
}

function gitSection(report: Report): string {
  const { git } = report.run;
  const title = heading(COPY.setup.heading.git);
  if (git === undefined) return `<section data-rs="git">${title}<p>${e(COPY.setup.gitNone)}</p></section>`;
  if (git === null) return `<section data-rs="git">${title}<p>${e(COPY.run.gitUnknown(report.run.gitReason))}</p></section>`;
  const { label } = COPY.run;
  const branch = git.branch === null ? e(COPY.setup.detached) : e(git.branch);
  const lfs = git.notCompared !== undefined && git.notCompared >= 1 ? row('not-compared', label.notCompared, e(COPY.run.notCompared(git.notCompared))) : '';
  const notNamed = git.dirty === true && git.files === undefined ? `<p class="rs-note">${e(COPY.setup.filesNotRecorded)}</p>` : '';
  const facts = [
    row('commit', label.commit, `<code>${e(git.commit)}</code>`),
    row('branch', label.branch, branch),
    row('dirty', label.dirty, e(dirtySentence(report, git))),
    lfs,
  ].join('');
  return `<section data-rs="git">${title}<dl class="rs-facts">${facts}</dl>${notNamed}${fileList(git)}</section>`;
}

const stateWord = (state: string): string => (Object.hasOwn(COPY.setup.state, state) ? COPY.setup.state[state as keyof typeof COPY.setup.state] : state);

function settingRows(settings: RunConfig['settings']): string {
  const items = settings.map((s) => {
    const value = s.value === '' ? `<span class="rs-empty">${e(COPY.setup.emptyValue)}</span>` : `<code class="rs-val">${e(s.value)}</code>`;
    return `<li data-setting="${e(s.key)}" data-state="${e(s.state)}"><code class="rs-key">${e(s.key)}</code> <span class="rs-tag">${e(stateWord(s.state))}</span> ${value}</li>`;
  });
  return `<ul class="rs-settings">${items.join('')}</ul>`;
}

/**
 * The settings that differ from the default first; every other setting in a second fold, closed. A closed fold prints its summary and
 * nothing else, so the printed copy (`forPrint`) writes the summary and leaves the rows out.
 */
function settingsBlock(config: RunConfig, forPrint: boolean): string {
  const differ = config.settings.filter((s) => s.state !== 'default');
  const rest = config.settings.filter((s) => s.state === 'default');
  const first = differ.length === 0 ? `<p>${e(COPY.setup.nothingDiffers)}</p>` : settingRows(differ);
  const rows = forPrint ? '' : settingRows(rest);
  const fold = rest.length === 0 ? '' : `<details class="rs-defaults" data-part="run-setup-defaults"><summary>${e(COPY.setup.defaultsFold(rest.length))}</summary>${rows}</details>`;
  return `<h3 class="rs-sub">${e(COPY.setup.differHeading(differ.length))}</h3><p class="rs-note">${e(COPY.setup.stateKey)}</p>${first}${fold}`;
}

function flagRows(flags: RunConfig['flags']): string {
  if (flags.length === 0) return `<p>${e(COPY.setup.flagsNone)}</p>`;
  const items = flags.map((f) => `<li data-flag="${e(f.name)}"><code class="rs-key">${e(f.name)}</code>${f.value === '' ? '' : ` <code class="rs-val">${e(f.value)}</code>`}</li>`);
  return `<ul class="rs-flags" data-part="run-setup-flags">${items.join('')}</ul>`;
}

function envRows(env: RunConfig['env']): string {
  if (env.length === 0) return `<p>${e(COPY.setup.envNone)}</p>`;
  return `<ul class="rs-env" data-part="run-setup-env">${env.map((name) => `<li><code>${e(name)}</code></li>`).join('')}</ul>`;
}

function configSection(report: Report, forPrint: boolean): string {
  const { config } = report.run;
  const title = heading(COPY.setup.heading.config);
  if (config === undefined) return `<section data-rs="config">${title}<p>${e(COPY.setup.noRecord)}</p></section>`;
  const file = config.file === null ? e(COPY.setup.noConfigFile) : `<code>${e(config.file)}</code>`;
  const head = `<dl class="rs-facts">${row('config-file', COPY.setup.configFile, file)}</dl>`;
  return `<section data-rs="config">${title}${head}${settingsBlock(config, forPrint)}</section><section data-rs="flags">${heading(COPY.setup.heading.flags)}${flagRows(config.flags)}</section><section data-rs="env">${heading(COPY.setup.heading.env)}${envRows(config.env)}</section>`;
}

/** The inside of the open fold, and of its printed copy (`forPrint`: the rows of the closed fold of defaults are left out). */
export function setupBody(report: Report, forPrint = false): string {
  return `${runRows(report)}${gitSection(report)}${configSection(report, forPrint)}`;
}
