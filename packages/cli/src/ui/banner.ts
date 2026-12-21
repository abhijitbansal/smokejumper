import { appSourceLabel, redactText, type RunApp, type RunGit } from '@smokejumper/core';
import { plainLine } from '../text';
import { fitLine } from './lines';
import type { Style } from './style';

export interface BannerInput {
  version: string;
  command: string;
  target?: string;
  detail?: string;
  git?: RunGit | null;
  app?: RunApp | null;
}

const COMMIT_CHARS = 7;

function dirtyPart(git: RunGit): string {
  if (git.dirty === null) return ', uncommitted changes not checked';
  if (!git.dirty) return '';
  if (git.changedFiles === null) return ', dirty';
  return `, dirty: ${git.changedFiles} ${git.changedFiles === 1 ? 'file' : 'files'} not committed`;
}

function commitLine(git: RunGit): string {
  const where = git.branch === null ? ' (detached)' : ` on ${plainLine(redactText(git.branch))}`;
  return `  commit ${plainLine(git.commit.slice(0, COMMIT_CHARS))}${where}${dirtyPart(git)}`;
}

/**
 * The lines that open a run: the tool and command, the target, the commit and the app version. A value is one line of plain text
 * (it may come from a report, a branch name or a URL typed by a person), and every line is cut to the terminal's width now.
 * The caller redacts the target: `plainLine` does not.
 */
export function renderBanner(input: BannerInput, style: Style): string[] {
  const lines = [style.tone('bold', fitLine(`${style.glyph.mark} smokejumper ${plainLine(input.version)}  ${plainLine(input.command)}`, style))];
  if (input.target !== undefined) {
    const detail = input.detail === undefined ? '' : `  ${plainLine(input.detail)}`;
    lines.push(fitLine(`  ${plainLine(input.target)}${detail}`, style));
  }
  if (input.git) lines.push(fitLine(commitLine(input.git), style));
  if (input.app) lines.push(fitLine(`  app ${plainLine(input.app.version)} (${appSourceLabel(input.app.source)})`, style));
  return lines;
}
