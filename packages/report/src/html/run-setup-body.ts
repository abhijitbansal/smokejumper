/**
 * What opens under "How this run was set up": every setting, the routes left out, the flags, the names of the environment variables
 * and the git status. Everything here is text of a report (a hand-edited one may hold any text): each value goes through
 * `escapeHtml` where it is written, and no state is told by a colour: a state is a word.
 */
import type { Report, RunConfig, RunExcluded, RunGit } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';
import { settingsBlock, type SettingDocs } from './run-setup-settings';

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

const section = (name: string, title: string, body: string): string => `<section data-rs="${name}"><h3>${e(title)}</h3>${body}</section>`;
const row = (name: string, label: string, value: string): string => `<div data-rs-fact="${name}"><dt>${e(label)}</dt><dd>${value}</dd></div>`;

/** The uncommitted files: each with its two status characters and a word, then how many more there were. Empty when the report names none. */
function fileList(git: RunGit): string {
  const files = git.files ?? [];
  const items = files.map(
    (f) => `<li data-status="${e(f.status)}"><span class="rs-st"><code class="rs-code">${e(f.status)}</code> ${e(fileStateWord(f.status))}</span> <code class="rs-path">${e(f.path)}</code></li>`,
  );
  const rest = files.length === 0 ? COPY.setup.noneListed : COPY.setup.more;
  const more = git.moreFiles !== undefined && git.moreFiles >= 1 ? `<li data-part="run-setup-more">${e(rest(git.moreFiles))}</li>` : '';
  return items.length + more.length === 0 ? '' : `<ul class="rs-files" data-part="run-setup-files">${items.join('')}${more}</ul>`;
}

/** What the report says of the uncommitted changes: the sentence of the health block, or "clean". */
function dirtySentence(report: Report, git: RunGit): string {
  if (git.dirty === true) return COPY.run.dirty(git.changedFiles);
  return git.dirty === false ? COPY.setup.clean : COPY.run.dirtyUnknown(report.run.gitReason);
}

function gitBody(report: Report): string {
  const { git } = report.run;
  if (git === undefined) return `<p>${e(COPY.setup.gitNone)}</p>`;
  if (git === null) return `<p>${e(COPY.run.gitUnknown(report.run.gitReason))}</p>`;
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
  return `<dl class="rs-facts">${facts}</dl>${notNamed}${fileList(git)}`;
}

const codeList = (items: readonly string[]): string => `<ul class="rs-env">${items.map((item) => `<li><code>${e(item)}</code></li>`).join('')}</ul>`;

/** The patterns the run was told to leave out, then the first paths they matched and how many more there were. */
function excludedBody(excluded: RunExcluded): string {
  const patterns = excluded.patterns.length === 0 ? '' : `<p class="rs-note">${e(COPY.setup.excludedPatterns)}</p>${codeList(excluded.patterns)}`;
  const paths = excluded.paths.length === 0 ? '' : `<p class="rs-note">${e(COPY.setup.excludedPaths)}</p>${codeList(excluded.paths)}`;
  const more = excluded.more >= 1 ? `<p class="rs-note">${e(COPY.setup.more(excluded.more))}</p>` : '';
  const byQuery = excluded.byQuery === undefined ? '' : `<p class="rs-note">${e(COPY.setup.excludedByQuery(excluded.byQuery))}</p>`;
  return `${patterns}${paths}${more}${byQuery}`;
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

/** The inside of the expander, and of its printed copy (`forPrint`: the settings at their default are counted and not written). */
export function setupBody(report: Report, docs: SettingDocs, forPrint = false): string {
  const { config, excluded } = report.run;
  const { heading } = COPY.setup;
  const settings = config === undefined ? `<p>${e(COPY.setup.noRecord)}</p>` : settingsBlock(config, docs, forPrint);
  const leftOut = excluded === undefined ? '' : section('excluded', heading.excluded, excludedBody(excluded));
  const flags = config === undefined ? '' : section('flags', heading.flags, flagRows(config.flags));
  const env = config === undefined ? '' : section('env', heading.env, envRows(config.env));
  return `${section('config', heading.config, settings)}${leftOut}${flags}${env}${section('git', heading.git, gitBody(report))}`;
}
