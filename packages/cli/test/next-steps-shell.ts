import { execFileSync } from 'node:child_process';

/**
 * Splits a pasted line into its words the way a POSIX shell does, for the one shape the tool prints: bare words made of safe
 * characters, single-quoted runs, `\'` outside quotes, and a whole word `<name>` that stands for something to fill in. It
 * throws on anything a shell would act on (an unquoted `$`, a backtick, `;`, `&`, `|`, a glob or a newline), so a test that
 * splits a hint also proves that nothing in it is live.
 */
export function shellSplit(line: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let i = 0;
  const add = (text: string): void => {
    word = (word ?? '') + text;
  };
  while (i < line.length) {
    const ch = line[i] as string;
    if (ch === ' ') {
      if (word !== null) words.push(word);
      word = null;
      i += 1;
    } else if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) throw new Error(`unterminated quote in: ${line}`);
      add(line.slice(i + 1, end));
      word ??= '';
      i = end + 1;
    } else if (ch === '\\') {
      if (i + 1 >= line.length) throw new Error(`dangling backslash in: ${line}`);
      add(line[i + 1] as string);
      i += 2;
    } else if (/[A-Za-z0-9_@%+:,./-]/.test(ch)) {
      add(ch);
      i += 1;
    } else if (ch === '<' && word === null) {
      const close = line.indexOf('>', i);
      const name = close < 0 ? '' : line.slice(i, close + 1);
      if (!/^<[a-z-]+>$/.test(name) || (line[close + 1] !== undefined && line[close + 1] !== ' ')) throw new Error(`live "<" in: ${line}`);
      add(name);
      i = close + 1;
    } else {
      throw new Error(`unquoted ${JSON.stringify(ch)} in: ${line}`);
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** What `/bin/sh` itself makes of a line with no placeholder in it: its words, NUL-separated by printf. A second opinion on `shellSplit`. */
export function shWords(line: string): string[] {
  const out = execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${line}`], { encoding: 'utf8' });
  return out.split('\0').slice(0, -1);
}
