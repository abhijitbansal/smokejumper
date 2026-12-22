/** `--viewports` of `crawl` and `--widths` of `review` (D411): widths in pixels and screen names, mixed, comma-separated. */
import { isScreenName, isScreenNameShape, MAX_SCREEN_PX, MIN_SCREEN_PX, sameWidthProblem, SCREEN_NAMES, SCREEN_PRESETS, screenForWidth, withoutRepeats, type Screen } from '@smokejumper/spec';

export type ScreenPart = number | string;

/** What a part may be, said by the error of a value that has a part that is neither. */
export const SCREEN_PARTS = `comma-separated widths from ${MIN_SCREEN_PX} to ${MAX_SCREEN_PX} or screen names`;

const isPart = (part: ScreenPart): boolean => (typeof part === 'number' ? part >= MIN_SCREEN_PX && part <= MAX_SCREEN_PX : isScreenNameShape(part));

/** The parts of the value, or null when a part is no width and cannot be a name. Which names exist is judged later (`screensOfParts`). */
export function parseViewports(raw: string): ScreenPart[] | null {
  const parts = raw.split(',').map((p) => p.trim()).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  return parts.every(isPart) ? withoutRepeats(parts) : null;
}

/** A screen with a name: one of the config's, or one a report names. */
type Named = Pick<Screen, 'name' | 'width'>;

/** The screen of a part: the one of `own` with that width or name, else the preset of the name, else the size the width has by itself. */
function screenOfPart<S extends Named>(part: ScreenPart, own: readonly S[]): S | Screen | undefined {
  if (typeof part === 'number') return own.find((s) => s.width === part) ?? screenForWidth(part);
  return own.find((s) => s.name === part) ?? (isScreenName(part) ? screenForWidth(SCREEN_PRESETS[part].width) : undefined);
}

/** The names a part may be; a screen that is only named after its width (`1440px`) is said as a width. */
const namesOf = (own: readonly Named[]): string => [...new Set([...SCREEN_NAMES, ...own.map((s) => s.name).filter((name) => !/^\d+px$/.test(name))])].join(', ');

/** The screens of the parts, `own` being the screens of the project or of the run that have a name here; or why they cannot be used. */
export function screensOfParts<S extends Named>(parts: readonly ScreenPart[], own: readonly S[]): Array<S | Screen> | { problem: string } {
  const screens: Array<S | Screen> = [];
  for (const part of parts) {
    const screen = screenOfPart(part, own);
    if (screen === undefined) {
      return { problem: `"${part}" is not a screen; give a width in pixels (${MIN_SCREEN_PX} to ${MAX_SCREEN_PX}) or one of: ${namesOf(own)}` };
    }
    screens.push(screen);
  }
  const problem = sameWidthProblem(screens);
  return problem === null ? screens : { problem };
}
