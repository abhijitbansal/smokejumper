import { ciIsSet } from '../commands/report';

/** How a command shows itself on stderr (D340). `plain` is the lines agents and CI read; `rich` adds colour and, in Task 10, a live area. */
export interface UiMode {
  layout: 'rich' | 'plain';
  color: boolean;
  unicode: boolean;
  links: boolean;
}

/** Set to anything but empty, `0` or `false`: the plain lines on a terminal. It picks the output form and nothing else (D340). */
export const PLAIN_ENV = 'SMOKEJUMPER_PLAIN';
export const DEFAULT_COLUMNS = 80;
export const MIN_COLUMNS = 40;
export const MIN_ROWS = 8;
export const MAX_COLUMNS = 120;

const PLAIN: UiMode = { layout: 'plain', color: false, unicode: false, links: false };
const UTF8 = /utf-?8/i;

export interface UiModeInput {
  env: Readonly<Record<string, string | undefined>>;
  stderrIsTTY: boolean;
  platform: NodeJS.Platform;
  json?: boolean;
  quiet?: boolean;
  /** the terminal's size when the command starts; undefined: not known */
  columns?: number;
  rows?: number;
}

/** The rule `ciIsSet` has for `CI`: not empty and not `0` or `false`. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

function isNonEmpty(value: string | undefined): boolean {
  return value !== undefined && value !== '';
}

function wantsColor(env: UiModeInput['env']): boolean {
  const force = env['FORCE_COLOR'];
  if (isNonEmpty(force)) return force !== '0' && (force as string).toLowerCase() !== 'false';
  return !isNonEmpty(env['NO_COLOR']);
}

function wantsUnicode(env: UiModeInput['env'], platform: NodeJS.Platform): boolean {
  const locale = [env['LC_ALL'], env['LC_CTYPE'], env['LANG']].find(isNonEmpty);
  if (locale !== undefined && !UTF8.test(locale)) return false;
  if (platform === 'win32') return isNonEmpty(env['WT_SESSION']) || isNonEmpty(env['TERM_PROGRAM']);
  return true;
}

/** Rich only on a terminal that is not CI, not asked to be plain, big enough and not `--json` or `--quiet`; otherwise the plain lines. */
export function uiMode(input: UiModeInput): UiMode {
  const { env } = input;
  const isPlain =
    !input.stderrIsTTY ||
    ciIsSet(env) ||
    isSet(env[PLAIN_ENV]) ||
    input.json === true ||
    input.quiet === true ||
    env['TERM'] === 'dumb' ||
    (input.columns !== undefined && input.columns < MIN_COLUMNS) ||
    (input.rows !== undefined && input.rows < MIN_ROWS);
  if (isPlain) return { ...PLAIN };
  return { layout: 'rich', color: wantsColor(env), unicode: wantsUnicode(env, input.platform), links: true };
}

/** The columns a line may fill: the terminal's width kept within MIN_COLUMNS and MAX_COLUMNS (DEFAULT_COLUMNS when not known), minus 1, so a full line never wraps in a terminal of MIN_COLUMNS or more. */
export function lineWidth(columns: number | undefined): number {
  const known = columns !== undefined && Number.isFinite(columns) ? columns : DEFAULT_COLUMNS;
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor(known))) - 1;
}
