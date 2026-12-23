import { maskPathKeepingWords, REDACTED, redactText } from '@smokejumper/core';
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

/** An address, or its path with what follows it, as origin, path, query, hash and the query inside the hash. */
const PARTS = /^([a-z][a-z\d+.-]*:\/\/[^/?#]*)?([^?#]*)(\?[^#]*)?(#[^?]*)?(.*)$/is;

// part by part, so that the cut the mask makes of a long path does not shorten an address
const maskSegments = (path: string): string => path.split('/').map(maskPathKeepingWords).join('/');

/**
 * An address as it may be shown or sent to a model: named secrets redacted, and each part of the path or of the hash that
 * may be a token by its shape replaced too: `/#/invite/<token>` has no name to know it by. A part that reads as words
 * stays (`maskPathKeepingWords`), so that an assertion can name the page. One written from the mask does not hold on the
 * page, so it is never cached.
 */
export function maskAddress(address: string): string {
  const [, origin = '', path = '', query = '', hash = '', rest = ''] = PARTS.exec(redactText(address)) ?? [];
  return `${origin}${maskSegments(path)}${query}${hash === '' ? '' : `#${maskSegments(hash.slice(1))}`}${rest}`;
}
