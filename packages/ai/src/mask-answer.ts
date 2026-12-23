import { REDACTED } from '@smokejumper/core';
import type { ZodType } from 'zod';

/** A word of a text that holds the mask, up to the quotes and brackets around it. */
const MASKED_WORDS = new RegExp(`[^\\s"'\`(),]*${REDACTED}[^\\s"'\`(),]*`, 'g');
const SENTENCE_END = /[.:;!?]+$/;
const MASK_WRITTEN = `an answer must not write "${REDACTED}": it stands for a part that was hidden from you, so use what the page shows`;

const stringsOf = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.values(value).flatMap(stringsOf) : [];

/**
 * The schema of a model's answer that also turns down one that writes the mask: a draft or a cached action with it could
 * only fail. A word that `madeFrom`, what the prompt was made from, already holds is the page's own and no mask.
 */
export function refusingMask<T>(schema: ZodType<T>, madeFrom: unknown): ZodType<T> {
  return schema.superRefine((answer, ctx) => {
    const held = stringsOf(madeFrom);
    const written = stringsOf(answer).flatMap((text) => text.match(MASKED_WORDS) ?? []);
    if (written.every((word) => held.some((text) => text.includes(word.replace(SENTENCE_END, ''))))) return;
    ctx.addIssue({ code: 'custom', message: MASK_WRITTEN });
  });
}
