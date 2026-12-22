// The globs of `run.excluded.patterns` of a stored report (D412). A report is input, and a regular expression made from its words
// can take minutes, so these are matched here: literal characters, `*`, `**`, `?`, `[name]` and plain brace lists, in one pass over the path.
// A path is told left out as `matchesExcludeGlobs` told it, for every glob that is read; a glob that is not read is counted by the caller.
import { decodeUnreserved } from '@smokejumper/spec';

const MAX_GLOB_CHARS = 200;
/** The most steps (glob characters times path characters) spent on the paths of one report; after that nothing more is told. */
const MAX_WORK = 50_000_000;
// no parentheses, braces, pipe or backslash (so no extglob; a brace list is expanded first), and no bracket but `[name]`
const PLAIN_PARTS = /^(?:[^()[\]{}|\\]|\[(?:\.\.\.)?[A-Za-z0-9_]+\])*$/;
// what picomatch, which the run used, reads in ways of its own: a leading `!` or `./`, a `+` after `]`, `*`, `?` or `+` (a
// quantifier to it), a `**` that is not a whole segment, and two `**` segments in a row
// a glob with no leading slash is read only as `**/` and a name that does not start with a star or a brace: picomatch reads `*`, `*/a`, `**/*` and `{,a}` on a path in ways of their own
const ODD_START = /^(?!\/|\*\*$|\*\*\/[^*{])/;
const ODD_PARTS = /^!|^\.\/|[\]*?+]\+|\*\*\*|[^/*]\*\*|\*\*[^/*]|\*\*\/\*\*|\/\//;

/** The most alternatives that the brace lists of one glob expand to. */
const MAX_ALTERNATIVES = 64;

/**
 * The glob with its plain brace lists written out (`/{a,b}/x` is `/a/x` and `/b/x`), or null: a brace group that is nested, open, a range
 * (`{1..3}`), of one item (picomatch reads it as text) or with a star in or next to it, or more alternatives than `MAX_ALTERNATIVES`.
 */
function expandBraces(glob: string): string[] | null {
  let alternatives = [''];
  let at = 0;
  while (at < glob.length) {
    const open = glob.indexOf('{', at);
    if (open < 0) break;
    const close = glob.indexOf('}', open);
    const items = close < 0 ? [] : glob.slice(open + 1, close).split(',');
    // a star next to a brace group is left to picomatch: written out, it could become a segment by itself, which needs a character
    if (items.length < 2 || items.some((item) => /[{*]|\.\./.test(item)) || glob[open - 1] === '*' || glob[close + 1] === '*') return null;
    // picomatch lets an empty item after `**/` take the slash before it too (`/*/**/{,a}` names `/b`), which the glob written out does not
    if (items.includes('') && glob.slice(0, open).endsWith('**/')) return null;
    alternatives = alternatives.flatMap((start) => items.map((item) => `${start}${glob.slice(at, open)}${item}`));
    if (alternatives.length > MAX_ALTERNATIVES) return null;
    at = close + 1;
  }
  return alternatives.map((start) => `${start}${glob.slice(at)}`);
}

/** The plain globs that a stored glob stands for; none when it is not one that the reader takes. */
function plainGlobs(glob: string): string[] {
  const expanded = glob.length <= MAX_GLOB_CHARS ? expandBraces(glob) : null;
  return expanded !== null && expanded.every((g) => PLAIN_PARTS.test(g) && !ODD_PARTS.test(g) && !ODD_START.test(g)) ? expanded : [];
}

export const isStoredGlob = (glob: string): boolean => plainGlobs(glob).length > 0;

/**
 * `one`: one character that is no `/`, of `of` when it is set; `star`: any but `/`; `any`: any; `opt`: may also go on after the
 * next `skip` tokens; `jump`: goes on after the next `skip` tokens only.
 */
type Token = { t: 'lit'; c: string } | { t: 'one'; of?: string } | { t: 'star' } | { t: 'any' } | { t: 'opt' | 'jump'; skip: number };

/** `[name]`: one of its characters, or itself as it is written, which is what a dynamic route is called. */
function classTokens(glob: string, at: number, close: number): Token[] {
  const literal = [...glob.slice(at, close + 1)].map((c): Token => ({ t: 'lit', c }));
  return [{ t: 'opt', skip: 2 }, { t: 'one', of: glob.slice(at + 1, close) }, { t: 'jump', skip: literal.length }, ...literal];
}

/** The tokens of the `**` that fills a segment at `at`, or null: `a/**` also names `a`, and `**\/b` also names `b`. */
function globstar(glob: string, at: number, tokens: Token[]): number | null {
  let end = at;
  while (glob[end] === '*') end += 1;
  const bounded = (at === 0 || glob[at - 1] === '/') && (end === glob.length || glob[end] === '/');
  if (end - at < 2 || !bounded) return null;
  if (at > 0) {
    // picomatch: a trailing `/**` after a segment that ends in a star needs its slash, and a leading `/**/` is two slashes with anything between
    const before = glob.slice(glob.lastIndexOf('/', at - 2) + 1, at - 1);
    if ((end === glob.length && before.endsWith('*') && before !== '**') || (at === 1 && end < glob.length)) {
      tokens.push({ t: 'any' });
      return end;
    }
    tokens.pop();
    tokens.push({ t: 'opt', skip: 2 }, { t: 'lit', c: '/' }, { t: 'any' });
    return end;
  }
  if (end === glob.length) {
    tokens.push({ t: 'any' });
    return end;
  }
  tokens.push({ t: 'opt', skip: 2 }, { t: 'any' }, { t: 'lit', c: '/' });
  return end + 1;
}

/** Whether the `*` at `at` is a segment by itself. */
const wholeSegment = (glob: string, at: number): boolean => (at === 0 || glob[at - 1] === '/') && (at === glob.length - 1 || glob[at + 1] === '/');

function tokensOf(glob: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < glob.length; ) {
    const c = glob[i] as string;
    const close = c === '[' ? glob.indexOf(']', i) : -1;
    const after = c === '*' ? globstar(glob, i, tokens) : null;
    if (after !== null) {
      i = after;
      continue;
    }
    // a `*` that is a whole segment names at least one character, as picomatch reads it
    if (c === '*') tokens.push(...(wholeSegment(glob, i) ? [{ t: 'one' } as Token, { t: 'star' } as Token] : [{ t: 'star' } as Token]));
    else if (c === '?') tokens.push({ t: 'one' });
    else if (close > 0) tokens.push(...classTokens(glob, i, close));
    else tokens.push({ t: 'lit', c });
    i = close > 0 ? close + 1 : i + 1;
  }
  return tokens;
}

/** Marks token `i` as one that may read the next character, and those that can be reached from it with no character. */
function reach(tokens: readonly Token[], states: Uint8Array, i: number): void {
  if (states[i] === 1) return;
  states[i] = 1;
  const token = tokens[i];
  if (token === undefined || token.t === 'lit' || token.t === 'one') return;
  if (token.t !== 'jump') reach(tokens, states, i + 1);
  if (token.t === 'opt' || token.t === 'jump') reach(tokens, states, i + 1 + token.skip);
}

/** The state after `token` read `c`, or -1. */
function read(token: Token, i: number, c: string): number {
  if (token.t === 'any') return i;
  if (token.t === 'star') return c === '/' ? -1 : i;
  if (token.t === 'lit') return c === token.c ? i + 1 : -1;
  if (token.t === 'one') return c !== '/' && (token.of === undefined || token.of.includes(c)) ? i + 1 : -1;
  return -1;
}

/** Whether the tokens name the whole of `text`: a set of states walks the text once, so no glob can make it go back. */
function names(tokens: readonly Token[], text: string): boolean {
  let states = new Uint8Array(tokens.length + 1);
  reach(tokens, states, 0);
  for (const c of text) {
    const next = new Uint8Array(tokens.length + 1);
    for (let i = 0; i < tokens.length; i += 1) {
      if (states[i] !== 1) continue;
      const to = read(tokens[i] as Token, i, c);
      if (to >= 0) reach(tokens, next, to);
    }
    states = next;
  }
  return states[tokens.length] === 1;
}

/**
 * The path as `matchesExcludeGlobs` tries it: with and without its trailing slashes, with and without its leading ones, and
 * without one trailing slash, which picomatch lets a glob leave out.
 */
function formsOf(path: string): string[] {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
  const written = [path, path.replace(/\/$/, ''), trimmed];
  // once as written and once with the unreserved characters decoded, as `matchesExcludeGlobs` reads a path
  const decoded = written.map(decodeUnreserved);
  return [...new Set([...written, ...decoded].flatMap((p) => [p, p.replace(/^\/+/, '')]))];
}

/**
 * Whether one of the globs names a path, in any letter case; a glob that is not a stored glob is not looked at (the caller
 * counts it). Undefined once the work of one report is done.
 */
export function storedGlobsMatcher(globs: readonly string[]): (path: string) => boolean | undefined {
  const compiled = globs.flatMap(plainGlobs).map((glob) => ({ glob: glob.toLowerCase(), tokens: tokensOf(glob.toLowerCase()) }));
  const known = new Map<string, boolean | undefined>();
  let work = MAX_WORK;
  const answer = (path: string): boolean | undefined => {
    // an empty segment (`//`) is read in ways of its own: not told, so the caller counts the page as maybe left out
    if (path.includes('//')) return undefined;
    const forms = formsOf(path.toLowerCase());
    for (const { glob, tokens } of compiled) {
      work -= (tokens.length + 1) * (path.length + 1) * forms.length;
      if (work < 0) return undefined;
      if (forms.some((form) => form === glob || names(tokens, form))) return true;
    }
    return false;
  };
  return (path) => {
    if (!known.has(path)) known.set(path, answer(path));
    return known.get(path);
  };
}
