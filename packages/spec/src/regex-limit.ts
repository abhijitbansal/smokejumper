// A regular expression of the config's `ignore`, run under a real time limit. A page decides what the text is, and some
// expressions take days on some texts, so the expression runs in Node's `vm`, whose `timeout` stops it while it runs.
import vm from 'node:vm';

export const REGEX_PATTERN = /^\/(.+)\/([a-z]*)$/s;

/** The longest one text may take, in milliseconds. */
export const REGEX_LIMIT_MS = 250;
/** Texts in one `vm` call: a call costs about 40 microseconds for its time limit, so a list goes in a few calls and not in one per text. */
const CHUNK = 500;

interface Compiled {
  sandbox: { re: RegExp; texts: readonly string[]; text: string };
  context: vm.Context;
  chunk: vm.Script;
  single: vm.Script;
}

const compiled = new Map<string, Compiled | null>();
/** Patterns that ran over the limit; they match nothing for the rest of the process. */
const switchedOff = new Set<string>();

function compile(pattern: string, source: string, flags: string): Compiled | null {
  if (compiled.has(pattern)) return compiled.get(pattern) ?? null;
  let made: Compiled | null = null;
  try {
    const re = new RegExp(source, flags);
    // a regular expression with the `g` or `y` flag keeps its position between texts: every text starts at 0
    const sandbox = { re, texts: [] as readonly string[], text: '' };
    made = {
      sandbox,
      context: vm.createContext(sandbox),
      chunk: new vm.Script('texts.map((t) => { re.lastIndex = 0; return re.test(t); })'),
      single: new vm.Script('re.lastIndex = 0; re.test(text)'),
    };
  } catch {
    made = null;
  }
  compiled.set(pattern, made);
  return made;
}

function isTimeout(error: unknown): boolean {
  return (error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
}

/** The answer for each text of one chunk, or the index of the text that ran over the limit. */
function runChunk(c: Compiled, texts: readonly string[]): { hits: boolean[] } | { slowAt: number; hits: boolean[] } {
  c.sandbox.texts = texts;
  try {
    return { hits: (c.chunk.runInContext(c.context, { timeout: REGEX_LIMIT_MS }) as unknown[]).map(Boolean) };
  } catch (error) {
    if (!isTimeout(error)) return { hits: texts.map(() => false) };
  }
  // the chunk as a whole was slow: find out whether one text is the cause, each with the limit of its own
  const hits: boolean[] = [];
  for (const [index, text] of texts.entries()) {
    c.sandbox.text = text;
    try {
      hits.push(Boolean(c.single.runInContext(c.context, { timeout: REGEX_LIMIT_MS })));
    } catch (error) {
      if (isTimeout(error)) return { slowAt: index, hits };
      hits.push(false);
    }
  }
  return { hits };
}

/**
 * Whether each text matches `pattern`: `/a regular expression/flags`, or a plain text that the text contains. An expression that
 * does not compile matches nothing. One that runs over `REGEX_LIMIT_MS` on a text counts that text and every later one as not
 * matched, and is switched off for the rest of the process; `timedOut` says so.
 */
export function matchTexts(pattern: string, texts: readonly string[]): { hits: boolean[]; timedOut: boolean } {
  const m = REGEX_PATTERN.exec(pattern);
  if (!m) return { hits: texts.map((text) => pattern !== '' && text.includes(pattern)), timedOut: false };
  if (switchedOff.has(pattern)) return { hits: texts.map(() => false), timedOut: true };
  const c = compile(pattern, m[1] as string, m[2] as string);
  if (c === null) return { hits: texts.map(() => false), timedOut: false };
  const hits: boolean[] = [];
  for (let start = 0; start < texts.length; start += CHUNK) {
    const result = runChunk(c, texts.slice(start, start + CHUNK));
    hits.push(...result.hits);
    if ('slowAt' in result) {
      switchedOff.add(pattern);
      hits.push(...texts.slice(hits.length).map(() => false));
      return { hits, timedOut: true };
    }
  }
  return { hits, timedOut: false };
}
