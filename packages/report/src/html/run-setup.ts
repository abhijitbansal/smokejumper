/**
 * The "Run setup" fold right under the masthead (v0.4, design section 3). Closed it is one line that the style cuts with an
 * ellipsis at every width (its title holds the whole text), and it takes the place of the run reference and the command that the
 * masthead used to carry. Open it shows how the run was made. Every value is text of a report: it is escaped where it is written.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { runRef } from './parts';
import { setupBody } from './run-setup-body';

const SHORT_COMMIT = 7;

/** The git part of the line, or undefined when git was not read or the run is not in a repository. */
function gitPart(git: Report['run']['git']): string | undefined {
  if (git === undefined || git === null) return undefined;
  const short = git.commit.slice(0, SHORT_COMMIT);
  if (git.dirty === true) return COPY.setup.partGit(short, git.changedFiles);
  return git.dirty === false ? COPY.setup.partGitClean(short) : COPY.setup.partGitUnchecked(short);
}

/** The config part of the line, or undefined for a report that holds no config. A setting that differs from its default counts as changed. */
function configPart(config: Report['run']['config']): string | undefined {
  if (config === undefined) return undefined;
  if (config.file === null) return COPY.setup.partNoConfig;
  return COPY.setup.partConfig(config.file, config.settings.filter((s) => s.state !== 'default').length);
}

/** The one line of the closed fold: the command and the run, the config, the git state. A part that is not known is left out. */
export function setupLine(report: Report): string {
  const { run } = report;
  const parts = [COPY.setup.partRun(run.command ?? run.mode, runRef(report)), configPart(run.config), gitPart(run.git)];
  return COPY.setup.line(parts.filter((part): part is string => part !== undefined));
}

/**
 * The fold, and a second copy of its body that only the printed page shows: a closed `<details>` does not print, and the page must
 * print the setup open with no script (`@media print` in the style swaps the two). Nothing in the second copy has an id or a script hook.
 */
export function runSetup(ctx: PageCtx): string {
  const line = e(setupLine(ctx.report));
  return `<details class="run-setup" data-part="run-setup" id="run-setup"><summary title="${line}"><span class="rs-line" data-part="run-setup-line">${line}</span></summary><div class="rs-body" data-part="run-setup-body">${setupBody(ctx.report)}</div></details>
<div class="rs-print" data-part="run-setup-print">${setupBody(ctx.report, true)}</div>`;
}
