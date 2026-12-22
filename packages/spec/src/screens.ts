import { z } from 'zod';
import { shownName } from './shown-name';

/** A screen size a page is checked at. A run holds one screen for a width: pages, findings and comparisons are told apart by the width. */
export interface Screen {
  name: string;
  width: number;
  height: number;
  /** a touch screen with a phone's page scaling: every screen narrower than a tablet */
  isMobile: boolean;
}

/** A screen of the project's own, as the config takes it: a height or a ratio, or neither for the usual height of that width. */
export interface ScreenSize {
  name: string;
  width: number;
  height?: number;
  ratio?: string;
}

/** The screens the config knows by name, narrowest first (D411). The sizes are CSS pixels of the whole screen, not of a browser window. */
export const SCREEN_PRESETS = {
  phone: { width: 375, height: 812 },
  tablet: { width: 768, height: 1024 },
  'windows-16': { width: 1536, height: 960 },
  'macbook-16': { width: 1728, height: 1117 },
} as const satisfies Record<string, { width: number; height: number }>;
export type ScreenName = keyof typeof SCREEN_PRESETS;
export const SCREEN_NAMES = Object.keys(SCREEN_PRESETS) as ScreenName[];

export type ViewportEntry = number | ScreenName | ScreenSize;

/** `viewports` when a config does not set it (D411). */
export const DEFAULT_VIEWPORTS: readonly ScreenName[] = ['phone', 'tablet', 'windows-16', 'macbook-16'];

export const MIN_SCREEN_PX = 200;
export const MAX_SCREEN_PX = 4000;
const TABLET_WIDTH = 768;
const PHONE_HEIGHT = 812;
const OTHER_HEIGHT = 900;
const SCREEN_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RATIO_PATTERN = /^([1-9]\d{0,3}):([1-9]\d{0,3})$/;
const SCREEN_KEYS = ['name', 'width', 'height', 'ratio'] as const;

export const isScreenName = (value: string): value is ScreenName => Object.hasOwn(SCREEN_PRESETS, value);
/** Whether a text can be a screen's name, a built-in one or a project's own. */
export const isScreenNameShape = (value: string): boolean => SCREEN_NAME_PATTERN.test(value);
const isMobileWidth = (width: number): boolean => width < TABLET_WIDTH;
const px = z.number().int().min(MIN_SCREEN_PX).max(MAX_SCREEN_PX);

/** The height a `W:H` ratio gives a width, in whole pixels; null for a text that is no ratio. */
export function heightOfRatio(width: number, ratio: string): number | null {
  const match = RATIO_PATTERN.exec(ratio);
  return match === null ? null : Math.round((width * Number(match[2])) / Number(match[1]));
}

/** The screen of a width alone: the named screen of that width, else one named after it with the usual height. */
export function screenForWidth(width: number): Screen {
  const name = SCREEN_NAMES.find((n) => SCREEN_PRESETS[n].width === width);
  if (name !== undefined) return { name, ...SCREEN_PRESETS[name], isMobile: isMobileWidth(width) };
  return { name: `${width}px`, width, height: isMobileWidth(width) ? PHONE_HEIGHT : OTHER_HEIGHT, isMobile: isMobileWidth(width) };
}

function screenOf(entry: ViewportEntry): Screen {
  if (typeof entry === 'number') return screenForWidth(entry);
  if (typeof entry === 'string') return screenForWidth(SCREEN_PRESETS[entry].width);
  const height = entry.height ?? (entry.ratio === undefined ? null : heightOfRatio(entry.width, entry.ratio)) ?? screenForWidth(entry.width).height;
  return { name: entry.name, width: entry.width, height, isMobile: isMobileWidth(entry.width) };
}

/** The screens of a checked `viewports` list, in its order. */
export const screensOf = (entries: readonly ViewportEntry[]): Screen[] => entries.map(screenOf);

const ACCEPTED = `a width in pixels (${MIN_SCREEN_PX} to ${MAX_SCREEN_PX}), a name (${SCREEN_NAMES.join(', ')}), or { name, width, height } or { name, width, ratio: '16:9' }`;

/** Why one entry cannot be used, in words that name what is accepted, or null. */
function entryProblem(entry: unknown): string | null {
  if (typeof entry === 'number') return px.safeParse(entry).success ? null : `must be ${ACCEPTED}`;
  if (typeof entry === 'string') return isScreenName(entry) ? null : `unknown screen "${entry}"; must be ${ACCEPTED}`;
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return `must be ${ACCEPTED}`;
  const { name, width, height, ratio } = entry as Record<string, unknown>;
  const unknown = Object.keys(entry).find((key) => !(SCREEN_KEYS as readonly string[]).includes(key));
  if (unknown !== undefined) return `unknown key "${shownName(unknown)}"; accepted keys: ${SCREEN_KEYS.join(', ')}`;
  if (typeof name !== 'string' || !SCREEN_NAME_PATTERN.test(name)) return 'name must be 1 to 32 lower-case letters, digits or hyphens';
  if (isScreenName(name)) return `the name "${name}" is a built-in screen; give yours another name`;
  if (!px.safeParse(width).success) return `width must be a whole number from ${MIN_SCREEN_PX} to ${MAX_SCREEN_PX}`;
  if (height !== undefined && ratio !== undefined) return 'takes a height or a ratio, not both';
  if (height !== undefined && !px.safeParse(height).success) return `height must be a whole number from ${MIN_SCREEN_PX} to ${MAX_SCREEN_PX}`;
  if (ratio === undefined) return null;
  const fromRatio = typeof ratio === 'string' ? heightOfRatio(width as number, ratio) : null;
  if (fromRatio === null) return "ratio must be written width:height, such as '16:9'";
  return px.safeParse(fromRatio).success ? null : `ratio ${ratio as string} gives a height of ${fromRatio} px; it must be from ${MIN_SCREEN_PX} to ${MAX_SCREEN_PX}`;
}

const sameWidth = (name: string, other: string, width: number): string =>
  `"${name}" and "${other}" are both ${width} px wide; a run takes one screen for a width, because runs are compared by width`;

/** Why screens cannot be those of one run: two of one width, in the words of the config; null when they can. */
export function sameWidthProblem(screens: ReadonlyArray<Pick<Screen, 'name' | 'width'>>): string | null {
  for (const [index, screen] of screens.entries()) {
    const same = screens.slice(0, index).find((s) => s.width === screen.width);
    if (same !== undefined) return sameWidth(screen.name, same.name, screen.width);
  }
  return null;
}

/** A list without the exact repeats of a plain width or of a name, which 0.3 took as one. */
export const withoutRepeats = <T>(entries: readonly T[]): T[] => entries.filter((entry, i) => typeof entry === 'object' || entries.indexOf(entry) === i);

/** Why a list of screens cannot be used: the first bad entry, else two of one width or of one name; null when it can. */
export function viewportsProblem(entries: readonly unknown[]): { index: number; message: string } | null {
  const byWidth = new Map<number, string>();
  const names = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const message = entryProblem(entry);
    if (message !== null) return { index, message };
    if (typeof entry !== 'object' && entries.indexOf(entry) < index) continue;
    const screen = screenOf(entry as ViewportEntry);
    const same = byWidth.get(screen.width);
    if (same !== undefined) return { index, message: sameWidth(screen.name, same, screen.width) };
    if (names.has(screen.name)) return { index, message: `two screens are named "${screen.name}"` };
    byWidth.set(screen.width, screen.name);
    names.add(screen.name);
  }
  return null;
}

const PIXELS_JSON_SCHEMA = { type: 'integer', minimum: MIN_SCREEN_PX, maximum: MAX_SCREEN_PX };

/** One entry of `viewports` for an editor (`configJsonSchema`): the forms `entryProblem` takes, without its rules that compare. */
export const VIEWPORT_ENTRY_JSON_SCHEMA = {
  anyOf: [
    PIXELS_JSON_SCHEMA,
    { type: 'string', enum: SCREEN_NAMES },
    {
      type: 'object',
      properties: {
        name: { type: 'string', pattern: SCREEN_NAME_PATTERN.source },
        width: PIXELS_JSON_SCHEMA,
        height: PIXELS_JSON_SCHEMA,
        ratio: { type: 'string', pattern: RATIO_PATTERN.source },
      },
      required: ['name', 'width'],
      additionalProperties: false,
    },
  ],
};

export const viewportsSchema = z
  .array(z.unknown())
  .min(1)
  .superRefine((entries, ctx) => {
    const problem = viewportsProblem(entries);
    if (problem !== null) ctx.addIssue({ code: 'custom', path: [problem.index], message: problem.message });
  })
  .transform((entries) => withoutRepeats(entries as ViewportEntry[]));
