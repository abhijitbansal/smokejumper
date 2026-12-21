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

/** How many settings changed, or undefined for a report that holds no config. Only the state `changed` counts; `set` is no change. */
function changedPart(config: Report['run']['config']): string | undefined {
  return config === undefined ? undefined : COPY.setup.partChanged(config.settings.filter((s) => s.state === 'changed').length);
}

/**
 * The one line of the closed fold. What matters comes first, because the style cuts the end at a narrow width: the settings that
 * changed, the git state, the config file, and last the command and the run reference. A part that is not known is left out.
 */
export function setupLine(report: Report): string {
  const { run } = report;
  const file = run.config?.file ?? undefined;
  const parts = [changedPart(run.config), gitPart(run.git), file, COPY.setup.partRun(run.command ?? run.mode, runRef(report))];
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
