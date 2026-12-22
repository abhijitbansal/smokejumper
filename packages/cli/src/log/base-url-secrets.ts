/**
 * The secrets an address of the app holds itself (D427): the password of its user info, or the user name when there is no password
 * (it is then the key), the pair as the browser sends it, and the values of its query parameters with a sensitive name, each as
 * written and as it reads. The address is redacted by its shape where a report names it; the same value in a page text or a
 * message is not.
 */
import { isSensitiveQueryName } from '@smokejumper/core';

/** `text` with its escapes read, or itself when they are not UTF-8. */
function read(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The value of every query parameter of `search` with a sensitive name: as written, and as a form and as an address read it. */
function queryValues(search: string): string[] {
  return search.slice(1).split('&').flatMap((pair) => {
    const equals = pair.indexOf('=');
    if (equals === -1 || !isSensitiveQueryName(pair.slice(0, equals))) return [];
    const value = pair.slice(equals + 1);
    return [value, read(value), read(value.replaceAll('+', ' '))];
  });
}

export function baseURLSecrets(baseURL: string): string[] {
  const { username, password, search } = new URL(baseURL);
  const user = username === '' && password === '' ? [] : [Buffer.from(`${read(username)}:${read(password)}`, 'utf8').toString('base64')];
  const secret = password === '' ? username : password;
  return [...new Set([secret, read(secret), ...user, ...queryValues(search)])].filter((value) => value !== '');
}
