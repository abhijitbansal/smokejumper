/**
 * Motion rules that need no browser to hold. A file of its own, with no import, so that scripts/check-build.mjs can
 * run them under Node.
 */

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** A looping recording starts by itself only when the visitor has not asked for reduced motion (F15). */
export const mayAutoplay = (reducedMotion: boolean): boolean => !reducedMotion;

/** The name of the control that stops or starts a recording, from whether it plays now. */
export const playLabel = (playing: boolean, subject: string): string => `${playing ? 'Pause' : 'Play'} ${subject}`;
