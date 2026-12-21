import { redactText } from '@smokejumper/core';
import { plainLine } from './text';

/**
 * The text of an error as one plain line for a terminal: a credential in it is not printed (D178), and a control character, which a
 * message may carry from a report, a config, a flag or a file name, becomes a space, so it cannot move the cursor, set a title or
 * forge a line. Every `error:` line that holds text from outside goes through it (S4, F13).
 */
export const errorText = (text: string): string => plainLine(redactText(text));
