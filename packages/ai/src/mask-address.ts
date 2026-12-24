import { maskPathKeepingWords, redactText } from '@smokejumper/core';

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
