import type { GivenFlag } from '../given-flags';

/** One next step: a short reason, and the command to paste when there is one. The reason holds no text from a page, a file or a diff. */
export interface Hint {
  reason: string;
  /** the whole line to paste, prefix included; null: a step that has no command to run (an AI review is the person's call) */
  command: string | null;
}

/** The text of a hint as one line: `reason: command`, or the reason alone. */
export function hintText(hint: Hint): string {
  return hint.command === null ? hint.reason : `${hint.reason}: ${hint.command}`;
}

/** What the person typed on the command line that a hint needs: set by `runCli` before the action runs (a test of a command that skips `runCli` passes it). */
export interface Given {
  flags: readonly GivenFlag[];
  json: boolean;
  quiet: boolean;
  cwd?: string;
  config?: string;
}

/** What a hint may know besides the outcome of the command: where it ran and how it was started. */
export interface HintContext {
  /** how the person typed the tool: `npx smokejumper`, or `smokejumper` when it is on the path */
  prefix: string;
  /** the machine's platform: on `win32` a value goes into a command only as a plain word, with no quoting (cmd.exe has no safe quote) */
  platform?: NodeJS.Platform;
  /** a config file is there for the working directory (found by the same walk the commands use) */
  hasConfig: boolean;
  /** the working directory is in a git repository: `--changed` and `impact` need one */
  hasGit: boolean;
  /** stderr is a terminal: a person reads it, and a command that opens a window may be offered */
  terminal: boolean;
  /** `CI` is set: nobody reads the hints, so there are none */
  ci: boolean;
  json: boolean;
  quiet: boolean;
  /** the flags the person typed, so a hint never offers what they just did */
  given: readonly GivenFlag[];
  /** `--cwd` as typed, carried onto each command so it runs in the same place */
  cwd?: string;
  /** `--config` as typed, carried the same way */
  config?: string;
}

/**
 * A word of a command. A `lit` is typed by the tool and is safe as it stands; an `ext` comes from outside (a URL, a path, a name)
 * and is quoted for a shell, or replaced by `<placeholder>` when it cannot be made safe; a `ph` is a placeholder for the person to fill.
 */
export type Word = { lit: string } | { ext: string; placeholder: string } | { ph: string };
