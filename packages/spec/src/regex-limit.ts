// A regular expression of the config's `ignore`, run under a real time limit. A page decides what the text is, and some
// expressions take days on some texts, so the expression runs in Node's `vm`, whose `timeout` stops it while it runs.
import vm from 'node:vm';

export const REGEX_PATTERN = /^\/(.+)\/([a-z]*)$/s;

/** The longest one text may take, in milliseconds. */
export const REGEX_LIMIT_MS = 250;
/** The longest one pattern may take over all the texts it is asked about in a process, in milliseconds. */
export const REGEX_BUDGET_MS = 2_000;
/** Texts in one `vm` call: a call costs about 40 microseconds for its time limit, so a list goes in a few calls and not in one per text. */
const CHUNK = 500;

interface Compiled {
  sandbox: { re: RegExp; texts: readonly string[]; text: string };
  context: vm.Context;
  chunk: vm.Script;
  single: vm.Script;
}

/** Whether a pattern was switched off, and `spent` when the time over all texts ran out rather than one text's. */
export interface TextMatches {
  hits: boolean[];
  timedOut: boolean;
  spent?: true;
}

const compiled = new Map<string, Compiled | null>();
/** Patterns that ran over a limit; they match nothing for the rest of the process. */
const switchedOff = new Map<string, Omit<TextMatches, 'hits'>>();
/** The milliseconds each pattern has taken so far. */
const usedMs = new Map<string, number>();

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

/** The answer for each text of one batch, or null when the call ran over the limit. A batch of one has the limit to itself. */
function runBatch(c: Compiled, texts: readonly string[]): boolean[] | null {
  c.sandbox.texts = texts;
  c.sandbox.text = texts[0] as string;
  try {
    if (texts.length === 1) return [Boolean(c.single.runInContext(c.context, { timeout: REGEX_LIMIT_MS }))];
    return (c.chunk.runInContext(c.context, { timeout: REGEX_LIMIT_MS }) as unknown[]).map(Boolean);
  } catch (error) {
    return isTimeout(error) ? null : texts.map(() => false);
  }
}

/** Switches the pattern off and counts every text not yet answered as not matched. */
function switchOff(pattern: string, why: Omit<TextMatches, 'hits'>, hits: readonly boolean[], count: number): TextMatches {
  switchedOff.set(pattern, why);
  return { hits: [...hits, ...new Array<boolean>(count - hits.length).fill(false)], ...why };
}

/** The texts in calls of `CHUNK`. A call that is slow as a whole is run again text by text, to find whether one is the cause. */
function runAll(pattern: string, c: Compiled, texts: readonly string[], now: () => number): TextMatches {
  const hits: boolean[] = [];
  let oneByOneUntil = 0;
  while (hits.length < texts.length) {
    const used = usedMs.get(pattern) ?? 0;
    if (used >= REGEX_BUDGET_MS) return switchOff(pattern, { timedOut: true, spent: true }, hits, texts.length);
    const start = hits.length;
    const batch = texts.slice(start, start + (start < oneByOneUntil ? 1 : CHUNK));
    const began = now();
    const answers = runBatch(c, batch);
    usedMs.set(pattern, used + now() - began);
    if (answers !== null) hits.push(...answers);
    else if (batch.length === 1) return switchOff(pattern, { timedOut: true }, hits, texts.length);
    else oneByOneUntil = start + batch.length;
  }
  return { hits, timedOut: false };
}

/**
 * Whether each text matches `pattern`: `/a regular expression/flags`, or a plain text that the text contains. An expression that
 * does not compile matches nothing. One that runs over `REGEX_LIMIT_MS` on a text, or over `REGEX_BUDGET_MS` on all its texts
 * together, counts every text it has not answered as not matched and is switched off for the rest of the process; `timedOut`
 * says so, and `spent` that it was the time over all texts.
 */
export function matchTexts(pattern: string, texts: readonly string[], now: () => number = () => performance.now()): TextMatches {
  const m = REGEX_PATTERN.exec(pattern);
  if (!m) return { hits: texts.map((text) => pattern !== '' && text.includes(pattern)), timedOut: false };
  const off = switchedOff.get(pattern);
  if (off) return { hits: texts.map(() => false), ...off };
  const c = compile(pattern, m[1] as string, m[2] as string);
  if (c === null) return { hits: texts.map(() => false), timedOut: false };
  return runAll(pattern, c, texts, now);
}
