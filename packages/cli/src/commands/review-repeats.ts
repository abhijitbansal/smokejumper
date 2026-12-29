/**
 * Which findings of an ingest report again what is already reported: by an earlier answer file of the same ingest, or by a
 * code check of the run. A wrong drop is worse than a repeat, so every rule asks for the same route and the same element
 * or text and kind of fault, and in doubt both stay. Pure: the answers and the report are input, and nothing of either is
 * ever read as more than text.
 */
import type { Report, ReviewFinding } from '@smokejumper/core';
import { siteValue } from './review-paths';

type CodeFinding = Report['findings'][number];

/** A finding by where its answer holds it. */
export interface Placed {
  file: string;
  index: number;
  finding: ReviewFinding;
}

export interface Dropped extends Placed {
  /** what it repeats and why, as the line of the ingest says it */
  reason: string;
  /** the finding of an earlier file it repeats; absent when it repeats a code check */
  of?: Placed;
  /** the id of the finding of a code check it repeats */
  check?: string;
}

type Kind = 'covered' | 'cut' | 'contrast' | 'alignment' | 'spacing' | 'spelling' | 'missing-picture' | 'sideways' | 'stretched';

/** The words of a title that name a kind of fault. A title that names two kinds, or none, has no kind. */
const KINDS: ReadonlyArray<[Kind, RegExp]> = [
  ['covered', /\b(?:covers?|covered|covering|hides?|hidden|hiding|overlaps?|overlapped|overlapping|obscures?|obscured|obscuring|on top of|lies over|behind)\b/g],
  ['cut', /\b(?:cut off|cut|clipped|clips|clipping|truncated|truncates|truncation|off[- ]screen|past the (?:edge|screen))\b/g],
  ['contrast', /\b(?:low[- ]contrast|contrast|hard to read|unreadable|illegible|faint)\b/g],
  ['alignment', /\b(?:misaligned|misalignment|alignment|not aligned|not in line|off the line)\b/g],
  ['spacing', /\b(?:spacing|gaps?|empty (?:space|area)|padding|margins?|crowded)\b/g],
  ['spelling', /\b(?:typos?|misspell(?:ed|ing|s)?|misspelt|spelling)\b/g],
  ['missing-picture', /\b(?:(?:missing|broken|blank) (?:image|picture|photo|logo|thumbnail|icon)s?|(?:image|picture|photo|logo|thumbnail|icon)s? (?:(?:is|are) )?(?:missing|broken|blank|not (?:loading|loaded|shown)))\b/g],
  ['sideways', /\b(?:scrolls? sideways|sideways scroll(?:ing)?|scrolls? horizontally|horizontal(?:ly)? scroll(?:s|ing|bar)?)\b/g],
  ['stretched', /\b(?:stretched|stretches|distorted|distorts|squashed)\b/g],
];

/** Words that say which part of a page is meant: two findings that differ in one are of two elements. */
const REGION = /\b(?:header|footer|nav|navigation|menu|sidebar|hero|modal|dialog|toolbar)\b/g;
const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'of', 'on', 'in', 'at', 'to', 'and', 'or', 'with', 'for', 'its', 'this', 'that', 'it', 'be', 'by', 'from', 'as', 'has']);
/** A quoted name of a picture file is the evidence, not text of the page. */
const PICTURE_FILE = /\.(?:png|jpe?g|svg|webp|gif)$|screenshots\//;

// a text that is one full stop or one exclamation mark keeps it: two buttons of one sign each are two
export const normalText = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/(?<=.)[.!]+$/, '');

/** The one kind of fault a title names; none when it names two or no kind. */
export function kindOf(title: string): Kind | undefined {
  const found = KINDS.filter(([, words]) => title.toLowerCase().match(words) !== null);
  return found.length === 1 ? found[0]?.[0] : undefined;
}

/** The content words of a title, the words of its kind as the one kind: `covers the price` and `hides the price` are alike. */
export function wordsOf(title: string): Set<string> {
  let text = title.toLowerCase();
  for (const [kind, words] of KINDS) text = text.replace(words, ` ${kind.replace('-', '')} `);
  return new Set((text.match(/[\p{L}\p{N}$€£%]+/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));
}

/**
 * A text in double, curly, low, single or back quotes, guillemets or corner brackets. A single quote opens only after no
 * letter and closes only before none, so the apostrophe of "page's" and "isn't" neither opens nor closes one. The low
 * quote stands before the curly one, whose opening mark closes it.
 */
const QUOTED =
  /"([^"]{1,200})"|„([^“”"]{1,200})[“”"]|“([^”]{1,200})”|«([^»]{1,200})»|「([^」]{1,200})」|`([^`\n]{1,200})`|‘((?:[^’\n]|’(?=\p{L})){1,200}?)’(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])'((?:[^'\n]|'(?=\p{L})){1,200}?)'(?![\p{L}\p{N}])/gu;

const quotesIn = (text: string): string[] => [...text.matchAll(QUOTED)].map((m) => normalText(m.slice(1).find((group) => group !== undefined) as string)).filter((q) => !PICTURE_FILE.test(q));
const textOf = (f: ReviewFinding): string => `${f.title}\n${f.detail}\n${f.evidence}`;
export const quotesOf = (f: ReviewFinding): Set<string> => new Set(quotesIn(textOf(f)));
/** The words of a text that name a part of the page. */
export const regionsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(REGION) ?? []);
const within =(small: ReadonlySet<string>, large: ReadonlySet<string>): boolean => [...small].every((x) => large.has(x));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && within(a, b);

/** The two name parts of a page, and none in common. */
export function namedApart(a: ReviewFinding, b: ReviewFinding): boolean {
  if (!sameSet(regionsOf(a.title), regionsOf(b.title))) return true;
  const [one, other] = [regionsOf(a.detail), regionsOf(b.detail)];
  return one.size > 0 && other.size > 0 && ![...one].some((r) => other.has(r));
}

/** The first instruction of the user that one of them names (D595). */
export const instructionOf = (members: readonly ReviewFinding[]): string | undefined => members.find((f) => f.instruction !== undefined)?.instruction;

/** Two findings that rest on two instructions are two, however alike they read. */
export const otherInstruction = (a: ReviewFinding, b: ReviewFinding): boolean => a.instruction !== undefined && b.instruction !== undefined && a.instruction !== b.instruction;

/** Why `later` is the same report as `earlier`; `undefined` when that is not clear. */
function repeats(earlier: ReviewFinding, later: ReviewFinding): string | undefined {
  if (earlier.route !== later.route || (earlier.url !== undefined && later.url !== undefined && earlier.url !== later.url)) return undefined;
  if (namedApart(earlier, later) || otherInstruction(earlier, later)) return undefined;
  const oneWidth = earlier.viewport === undefined || later.viewport === undefined || earlier.viewport === later.viewport;
  const [a, b] = [quotesOf(earlier), quotesOf(later)];
  // a text the later one quotes and the earlier one does not is another element, or one more
  if (!within(b, a)) return undefined;
  if (normalText(earlier.title) === normalText(later.title) && earlier.category === later.category) {
    // one title for two elements is common: with no text quoted on both sides, only the same words are the same fault
    const sameTexts = b.size > 0 || normalText(earlier.detail) === normalText(later.detail);
    return sameTexts && (oneWidth || b.size > 0) ? 'same route, title and category' : undefined;
  }
  const kind = kindOf(earlier.title);
  if (kind === undefined || kind !== kindOf(later.title) || !oneWidth || b.size === 0) return undefined;
  const [short, long] = [wordsOf(earlier.title), wordsOf(later.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= 2 && within(short, long) ? `same route, quoted text "${[...b][0]}" and kind of fault` : undefined;
}

/** What a finding says covers: the words before such a verb, or after "covered by" and "behind", in one clause. */
const COVERS = /^(.*?)\b(?:covers|covering|hides|hiding|overlaps|overlapping|obscures|obscuring|lies (?:over|on)|sits (?:over|on|in front of)|runs (?:across|into)|is (?:over|on top of|in front of|drawn over))\b/;
const COVERED_BY = /\b(?:(?:covered|hidden|overlapped|obscured) (?:by|behind|under|beneath)|behind)\b(.*)$/;
const CLAUSES = /[.!?](?=\s|$)|[,;:\n]|\b(?:and|but|because|while|which|so|where)\b/;
/** Words of a selector that say how a box is built or placed, not which box it is. */
const GENERIC = new Set(
  'div span section article main fixed sticky absolute relative top bottom left right box wrapper wrap container inner outer content item nth type child data testid aria label role class the flex grid full root app page active open show visible hidden'.split(' '),
);

/** The covers a finding names. A quoted text is taken out first: it is text of the page and says nothing by its own words. */
function namedCovers(f: ReviewFinding): string[] {
  const clauses = textOf(f).toLowerCase().replace(/"[^"]*"|“[^”]*”/g, '""').split(CLAUSES);
  return clauses.flatMap((clause) => [COVERS.exec(clause)?.[1], COVERED_BY.exec(clause)?.[1]]).filter((phrase): phrase is string => phrase !== undefined);
}

/** The words that name the element of a selector: those of its last part, without tags and classes any box could have. */
function elementWords(selector: string): string[] {
  const last = selector.trim().split(/\s*>\s*|\s+/).pop() ?? '';
  const words = last.replace(/:[\w-]+\([^)]*\)/g, '').split(/[^a-zA-Z]+|(?<=[a-z])(?=[A-Z])/);
  return words.map((w) => w.toLowerCase()).filter((w) => w.length >= 3 && !GENERIC.has(w));
}

/** `word` is in the set, in the singular or the plural. */
const isOf = (word: string, words: ReadonlySet<string>): boolean => words.has(word) || words.has(word.replace(/s$/, '')) || words.has(`${word}s`);

const lettersOf = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? [];

/** What may stand beside the name of a box that covers: any other word can name a part of it, or another box. */
const BOX_WORDS = 'a an the this that its their banner bar box bubble notice popup overlay layer panel widget sheet drawer toast window sticky fixed floating top bottom';
const BOX = new Set(BOX_WORDS.split(' '));

/**
 * The finding says what covers, and every cover it says is the element of the check itself: each word of the element's
 * name, and beside them only words that say what a box is. A "chat banner" is not the "cookie-banner", and "the close
 * button of the chat" is not the chat.
 */
function namesOnlyThisCover(f: ReviewFinding, selector: string): boolean {
  const element = elementWords(selector);
  const covers = namedCovers(f);
  if (element.length === 0 || covers.length === 0) return false;
  const name = new Set(element);
  return covers.every((phrase) => {
    const words = new Set(lettersOf(phrase));
    return element.every((word) => isOf(word, words)) && [...words].every((word) => isOf(word, name) || isOf(word, BOX));
  });
}

/** The names of the pictures of a run, which a finding cites as evidence: never a picture of the site. */
const SCREENSHOT = /screenshots\/[^\s"'`“”<>()]+|[^\s"'`“”<>()/]*@\d+(?:-part\d+)?\.png/gi;
const PICTURE = /\.(?:png|jpe?g|svg|webp|gif|avif|ico|bmp)$/;

/** The words of a text that could name a file: no query, no hash, no full stop behind them. */
const fileWords = (text: string): string[] =>
  text
    .replace(SCREENSHOT, ' ')
    .toLowerCase()
    .split(/[\s"'`“”<>()[\]{},;]+/)
    .map((word) => word.replace(/[.:!?]+$/, '').split(/[?#]/)[0] ?? '')
    .filter((word) => word !== '');

/** `word` is the whole name, path or address of the file at `at`. */
function namesFile(word: string, at: URL): boolean {
  const path = at.pathname.toLowerCase();
  if (!word.includes('//')) return word === path || path.endsWith(`/${word}`);
  try {
    const written = new URL(word);
    return written.host === at.host && written.pathname === path;
  } catch {
    return false;
  }
}

/**
 * What a finding may say of a fault that a check has: the words every one may use, and those of the one fault. A word
 * outside them can name another part of the page, another folder or another cause, and the finding is then kept.
 */
const PLAIN = 'a an the this that its it is are was be on in at of to by for than too off not no can cannot does do seen whole entire page screen viewport phone mobile narrow small px visitor';
const vocabulary = (words: string): ReadonlySet<string> => new Set(`${PLAIN} ${words}`.split(' '));
const SIDEWAYS_WORDS = vocabulary('scroll scrolls scrolling scrolled sideways horizontally horizontal wide wider widest width part right left side edge past beyond outside extends extending reach reaches sticks out content must has have bar itself');
const PICTURE_WORDS = vocabulary('missing broken blank empty frame box picture image photo logo thumbnail icon shows show shown where belongs belong load loads loading loaded appears there file');
const COVER_WORDS = vocabulary(`${BOX_WORDS} cover covers covering covered hide hides hiding hidden overlap overlaps overlapping overlapped obscure obscures obscuring obscured lie lies sit sits over under behind beneath front drawn run runs across into by read pressed tapped clicked reached`);

/** Every word of `text` is of `words` or one of the check's own `names`. */
const saysNoMore = (text: string, words: ReadonlySet<string>, names: ReadonlySet<string>): boolean => lettersOf(text).every((word) => isOf(word, words) || isOf(word, names));

export const withoutQuotes = (text: string): string => text.replace(/"[^"]*"|“[^”]*”/g, ' ');

/** The finding names the file that failed, by its whole name, no other picture, and nothing but that it is missing. */
function namesOnlyThisPicture(f: ReviewFinding, address: string, page: string): boolean {
  let at: URL;
  try {
    at = new URL(address, page);
  } catch {
    return false;
  }
  if ((at.pathname.split('/').pop() ?? '').length < 5) return false;
  const words = fileWords(textOf(f));
  if (!words.some((w) => namesFile(w, at)) || !words.every((w) => !PICTURE.test(w) || namesFile(w, at))) return false;
  const said = fileWords(withoutQuotes(`${f.title}\n${f.detail}`)).filter((w) => !namesFile(w, at));
  return saysNoMore(said.join(' '), PICTURE_WORDS, new Set(lettersOf(at.pathname)));
}

/** The title says that the page itself scrolls sideways, and nothing more: a box of the page that does is another fault. */
const PAGE_SCROLLS = /^(?:(?:the|this) )?(?:whole |entire )?(?:[\w-]+ )?page (?:itself )?scrolls? (?:sideways|horizontally)(?: (?:at|on) (?:\d+ ?px|(?:the |a )?(?:phone|mobile|(?:narrow|small) screen)))*$/;

/** What each check can be matched by: only what names the same text, page fault or file as the finding. */
const BY_CHECK: Partial<Record<string, (f: ReviewFinding, kind: Kind, check: CodeFinding) => boolean>> = {
  layout: (f, kind, { message }) => {
    const at = message.lastIndexOf(' covers ');
    if (kind !== 'covered' || at < 0) return false;
    const covered = new Set(quotesIn(message.slice(at)));
    const named = quotesOf(f);
    const element = message.slice(0, at);
    return named.size > 0 && within(named, covered) && namesOnlyThisCover(f, element) && saysNoMore(withoutQuotes(f.detail), COVER_WORDS, new Set(elementWords(element)));
  },
  overflow: (f, kind, { message }) => {
    if (kind !== 'sideways' || !PAGE_SCROLLS.test(normalText(f.title)) || !message.startsWith('Page scrolls sideways')) return false;
    const element = /: (.*?) extends past/.exec(message)?.[1] ?? '';
    return saysNoMore(withoutQuotes(f.detail), SIDEWAYS_WORDS, new Set(lettersOf(element)));
  },
  'failed-requests': (f, kind, { message, url }) => {
    const address = /^GET (\S+) .*\(image\)$/.exec(message)?.[1] ?? /^Cross-origin image (\S+) failed/.exec(message)?.[1];
    return kind === 'missing-picture' && address !== undefined && namesOnlyThisPicture(f, address, url);
  },
};

/** A word or a sign that joins a second thing to a sentence: a fault, a cause or an element. */
const JOINED = /[,;()]|\s[-–—]\s|\b(?:and|but|also|because|while|which|so|plus|as|due|since|with)\b/;

/** One sentence of detail that joins nothing and names no fault but that of its title. */
function saysOneThing(f: ReviewFinding, kind: Kind): boolean {
  const detail = withoutQuotes(f.detail).toLowerCase();
  if (detail.split(/[.!?](?=\s|$)|\n/).filter((sentence) => sentence.trim() !== '').length !== 1) return false;
  if (JOINED.test(`${withoutQuotes(f.title).toLowerCase()}\n${detail}`)) return false;
  return KINDS.every(([other, words]) => other === kind || detail.match(words) === null);
}

export const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 } as const;

/**
 * The code check that already reports `f`, at every width the finding speaks of: only when the finding says nothing more
 * than the check does. A check of the baseline is an accepted one, and drops nothing.
 */
function checkThatHas(f: ReviewFinding, code: readonly CodeFinding[], widths: readonly number[]): CodeFinding | undefined {
  const kind = kindOf(f.title);
  // a finding of several pages says more than one check of one page does, and one that rests on an instruction of the user too
  if (f.instruction !== undefined || kind === undefined || !saysOneThing(f, kind) || (f.alsoOn ?? []).some((route) => route !== f.route)) return undefined;
  const seenAt = f.viewport === undefined ? widths : [f.viewport];
  return code.find(
    (c) =>
      c.status === 'new' &&
      c.route === f.route &&
      (f.url === undefined || f.url === c.url || (c.urls ?? []).includes(f.url)) &&
      seenAt.every((w) => c.viewports.includes(w)) &&
      SEVERITY_RANK[f.severity] <= SEVERITY_RANK[c.severity] &&
      within(quotesOf(f), new Set(quotesIn(c.message))) &&
      BY_CHECK[c.source]?.(f, kind, c) === true,
  );
}

export const listed = (words: ReadonlyArray<string | number>): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** The longest detail a finding may hold (`reviewAnswerSchema`). */
export const MAX_DETAIL = 1000;

export const sentence = (text: string): string => (/[.!?]["”')]?$/.test(text) ? text : `${text}.`);

/** What the repeats of a finding said of its fault that it did not: their details, and their titles when those say more. */
function alsoReported(kept: ReviewFinding, repeats: readonly ReviewFinding[]): string[] {
  const said = new Set([normalText(kept.detail)]);
  const title = wordsOf(kept.title);
  return repeats.flatMap((repeat) => {
    const more = within(wordsOf(repeat.title), title) ? '' : `${sentence(repeat.title)} `;
    const detail = said.has(normalText(repeat.detail)) ? '' : repeat.detail;
    said.add(normalText(repeat.detail));
    return more === '' && detail === '' ? [] : [`Also reported: ${`${more}${detail}`.trim()}`];
  });
}

/**
 * The finding that stands for `kept` and its dropped repeats, so that nothing they said of the fault is lost: the highest
 * severity, the `loss` and `suggestion` of the first that has one, and their words behind the detail. It is of every width
 * only when the widths they were seen at are all of the run; else its own `viewport` stays and the detail names them.
 */
function withRepeats(kept: ReviewFinding, repeats: readonly ReviewFinding[], widths: readonly number[]): { finding: ReviewFinding; added: number; seen: string } {
  const all = [kept, ...repeats];
  const finding = { ...kept };
  finding.severity = all.reduce((top, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[top] ? f.severity : top), kept.severity);
  const loss = all.find((f) => f.loss !== undefined)?.loss;
  const suggestion = all.find((f) => f.suggestion !== undefined)?.suggestion;
  if (loss !== undefined) finding.loss = loss;
  if (suggestion !== undefined) finding.suggestion = suggestion;
  const instruction = instructionOf(all);
  if (instruction !== undefined) finding.instruction = instruction;
  const pages = [...new Set(all.flatMap((f) => f.alsoOn ?? []))].filter((route) => route !== kept.route);
  if (pages.length > 0) finding.alsoOn = pages;

  let seen = '';
  if (kept.viewport !== undefined && repeats.some((f) => f.viewport !== kept.viewport)) {
    const at = new Set(all.flatMap((f) => (f.viewport === undefined ? widths : [f.viewport])));
    if (widths.every((w) => at.has(w))) delete finding.viewport;
    else seen = `${listed([...at].sort((x, y) => x - y))} px`;
  }

  const added = alsoReported(kept, repeats);
  const more = [...added, ...(seen === '' ? [] : [`Seen at ${seen}.`])];
  if (more.length > 0) finding.detail = [kept.detail, ...more].map((part, i, parts) => (i === parts.length - 1 ? part : sentence(part))).join(' ');
  return { finding, added: added.length, seen };
}

/** What `after` holds that `before` did not, as the line of a drop says it. */
function takenWords(before: ReturnType<typeof withRepeats>, after: ReturnType<typeof withRepeats>): string[] {
  const [was, is] = [before.finding, after.finding];
  return [
    ...(is.severity === was.severity ? [] : [`severity ${is.severity}`]),
    ...(was.viewport !== undefined && is.viewport === undefined ? ['all widths'] : []),
    ...(after.seen === before.seen || after.seen === '' ? [] : [`the widths ${after.seen}, named in its detail`]),
    ...(is.loss === was.loss ? [] : ['its loss']),
    ...(is.suggestion === was.suggestion ? [] : ['its suggestion']),
    ...((is.alsoOn?.length ?? 0) === (was.alsoOn?.length ?? 0) ? [] : ['its other pages']),
    ...(after.added === before.added ? [] : ['its detail']),
  ];
}

/**
 * The findings of each file without what is already reported, and what was dropped. A finding is compared with the code
 * checks of the run and with the kept findings of the files before its own, never with another of its own file: one reader
 * that wrote two meant two. `widths` are the widths of the run; `places` say where the findings stood in the file as
 * written, when some were taken out, and `keptAt` where the kept ones did.
 */
export function dropRepeats(
  files: ReadonlyArray<{ name: string; findings: readonly ReviewFinding[]; places?: readonly number[] }>,
  code: readonly CodeFinding[],
  widths: readonly number[],
): { kept: ReviewFinding[][]; keptAt: number[][]; dropped: Dropped[] } {
  const earlier: Placed[] = [];
  const dropped: Dropped[] = [];
  // the repeats dropped for a kept finding; a later file is still compared with that finding as it was written
  const repeated = new Map<Placed, ReviewFinding[]>();
  const whole = (of: Placed): ReturnType<typeof withRepeats> => withRepeats(of.finding, repeated.get(of) ?? [], widths);
  const taken = files.map(({ name: file, findings, places }) => {
    const own: Placed[] = [];
    findings.forEach((finding, i) => {
      const index = places?.[i] ?? i;
      const check = checkThatHas(finding, code, widths);
      if (check !== undefined) return void dropped.push({ file, index, finding, check: check.id, reason: `repeats the code check ${check.source}: ${siteValue(check.message)}` });
      for (const of of earlier) {
        const why = repeats(of.finding, finding);
        if (why === undefined) continue;
        const heard = [...(repeated.get(of) ?? []), finding];
        const after = withRepeats(of.finding, heard, widths);
        // what does not fit in the kept one would be lost with the drop: both stay
        if (after.finding.detail.length > MAX_DETAIL) continue;
        const taken = takenWords(whole(of), after);
        repeated.set(of, heard);
        const more = taken.length === 0 ? '' : `; the kept one takes ${listed(taken)}`;
        return void dropped.push({ file, index, finding, of, reason: `repeats ${of.file} findings[${of.index}] ${JSON.stringify(of.finding.title)} (${why})${more}` });
      }
      own.push({ file, index, finding });
    });
    earlier.push(...own);
    return own;
  });
  return { kept: taken.map((own) => own.map((placed) => whole(placed).finding)), keptAt: taken.map((own) => own.map((placed) => placed.index)), dropped };
}
