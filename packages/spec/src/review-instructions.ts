/**
 * The user's own words to the AI review and the judge (D595): `review.instructions` of the config and `review` of a spec. One
 * text or a list of texts, in plain words. The limits keep a prompt small and each line one wish.
 */
import { z } from 'zod';

export const MAX_INSTRUCTION_CHARS = 300;
/** Per config and per spec. */
export const MAX_INSTRUCTIONS = 10;

/** The words as one line each: what a prompt shows and a report prints. A text of several lines cannot open a block of its own. */
export function instructionTexts(value: string | readonly string[] | undefined): string[] {
  const texts = value === undefined ? [] : typeof value === 'string' ? [value] : value;
  return texts.map((text) => text.replace(/\s+/g, ' ').trim());
}

const SHAPE = 'a text or a list of texts, in plain words';

/** What is wrong with one instruction; its length is counted in characters, not in UTF-16 units. */
function textProblem(text: string): string | undefined {
  const [shown] = instructionTexts(text);
  if (shown === '') return 'an instruction must not be empty';
  const length = [...(shown as string)].length;
  return length > MAX_INSTRUCTION_CHARS ? `${length} characters; at most ${MAX_INSTRUCTION_CHARS} for one instruction` : undefined;
}

// the limits stand in the JSON Schema of the config too, for an editor; the messages are those below
const text = z.string().meta({ minLength: 1, maxLength: MAX_INSTRUCTION_CHARS });

/** A union alone would report every bad value as one vague problem, so each rule says its own words. */
export const InstructionsSchema = z.union([text, z.array(text).meta({ maxItems: MAX_INSTRUCTIONS })], { error: SHAPE }).superRefine((value, ctx) => {
  const list = typeof value === 'string' ? [value] : value;
  if (list.length > MAX_INSTRUCTIONS) ctx.addIssue({ code: 'custom', message: `${list.length} instructions; at most ${MAX_INSTRUCTIONS} (join related ones into one)` });
  list.forEach((item, i) => {
    const problem = textProblem(item);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem, path: typeof value === 'string' ? [] : [i] });
  });
});
