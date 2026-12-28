/**
 * Which run of visible text is a fault of the `content` check (D581). A run is the text of one line as the reader sees it.
 * A wrong alarm costs more than a miss, so each rule names the shapes it takes and leaves every other one alone.
 */

export type ContentRule = 'raw-value' | 'placeholder-text' | 'translation-key';

export interface TextFault {
  rule: ContentRule;
  /** the part of the run that is wrong: the value, the mark or the key */
  token: string;
}

/** A longer run is prose, and prose is not judged. */
const MAX_RUN = 200;
/** The most words of a sentence that a value after a currency sign, or a count before a unit, is read in. */
const SHORT_WORDS = 8;

const VALUE = String.raw`(?:undefined|null|NaN|\[object Object\]|Invalid Date)`;
const MONEY = String.raw`[$€£¥₹]`;
const UNIT = String.raw`(?:%|${MONEY}|items?|results?|reviews?|km|mi|kg|[KMG]B|min(?:utes)?|hours?|days?)`;
/**
 * What may stand before the first value of a list, between two and after the last: a sign or a currency before a value, a
 * unit after it. The list is cut at its values and each piece is tested by itself, as a `-` or a `$` between two values can
 * belong to either: one pattern for the whole list tries every choice, and a text of 135 characters took it 8 seconds.
 */
const BEFORE = new RegExp(String.raw`^[-+]?(?:${MONEY}\s?)?$`);
const BETWEEN = new RegExp(String.raw`^(?:\s?${UNIT})?[\s,/|·•–—-]+[-+]?(?:${MONEY}\s?)?$`);
const AFTER = new RegExp(String.raw`^(?:\s?${UNIT})?[.!]?$`);

/** Whether the text is values and nothing else. */
function isValueList(text: string): boolean {
  const pieces = text.split(new RegExp(VALUE));
  const last = pieces.length - 1;
  return last > 0 && pieces.every((piece, i) => (i === 0 ? BEFORE : i === last ? AFTER : BETWEEN).test(piece));
}

// after a label; a label of documentation says what a thing can be, not what it is
// (the letters of a value count, so the label is told in the ways it is written: `nan` and `Nan` are words)
const LABEL = /^(?!(?:[Dd]efault|DEFAULT|[Rr]eturns?|RETURNS?|[Rr]eturn [Vv]alue|RETURN VALUE|[Tt]ype|TYPE|[Tt]ype[Oo]f)\b)[^:={}]{1,40}[:=]\s*/;

/** The shapes in which a value stands where the page means to show a value. Each holds `VALUE`. */
const SHAPES: readonly RegExp[] = [
  // a greeting by name
  new RegExp(String.raw`^(?:[Hh]ello|[Hh]i|[Hh]ey|[Ww]elcome(?: back)?|[Tt]hank you|[Tt]hanks|[Dd]ear)[,!]?\s+${VALUE}(?:\s+${VALUE})?[!.,]?$`),
  new RegExp(String.raw`\b(?:on|at|by|since|until|from|to|for|of)\s+(?:Invalid Date|\[object Object\])[.!]?$`),
];
/** Unmistakable in a short sentence too: an amount of money, and a count of things. */
const IN_SENTENCE: readonly RegExp[] = [new RegExp(String.raw`${MONEY}\s?(?:undefined|null|NaN)(?![\w.])`), new RegExp(String.raw`(?:^|\s)NaN\s?(?:%|items\b|results\b|reviews\b)`)];
const EACH_VALUE = new RegExp(VALUE);

/** Whether `token` is written as a text in quotes: then the page speaks of it. */
function isQuoted(run: string, token: string): boolean {
  const at = run.indexOf(token);
  return /["'`“‘«]\s*$/.test(run.slice(0, at)) && /^\s*["'`”’»]/.test(run.slice(at + token.length));
}

function rawValue(run: string): TextFault | null {
  const token = EACH_VALUE.exec(run)?.[0];
  if (token === undefined || isQuoted(run, token)) return null;
  const short = run.split(' ').length <= SHORT_WORDS;
  const isList = isValueList(run) || (LABEL.test(run) && isValueList(run.replace(LABEL, '')));
  return isList || SHAPES.some((shape) => shape.test(run)) || (short && IN_SENTENCE.some((shape) => shape.test(run))) ? { rule: 'raw-value', token } : null;
}

/** `{{ name }}`, `{{ price | currency }}` and `${name}`; a name in capitals only is a setting of a shell or a config. */
const MARK = /\{\{\s*[A-Za-z_$][\w$.]*(?:\s*\|\s*[\w$]+)?\s*\}\}|\$\{\s*[A-Za-z_$][\w$.]*\s*\}/;
const SPEAKS_OF_MARKS = /\b(?:templates?|syntax|variables?|placeholders?|insert\w*|merge|mustache|handlebars|liquid|interpolat\w*|replace\w*|use|write|type|set)\b/i;
const SPEAKS_OF_LOREM = /\b(?:placeholder|filler|dummy|latin|cicero|typesetting|generat\w*)\b/i;
const LOREM = /\blorem ipsum dolor\b|^lorem ipsum[.…]?$/i;

/** Whether the headings of a page, its title among them, say that lorem ipsum is what the page is about. */
export function isAboutLorem(headings: readonly string[]): boolean {
  return headings.some((heading) => /\blorem ipsum\b(?!\s+dolor)/i.test(heading));
}

function placeholder(run: string, loremPage: boolean): TextFault | null {
  if (!loremPage && LOREM.test(run) && !SPEAKS_OF_LOREM.test(run)) return { rule: 'placeholder-text', token: 'lorem ipsum' };
  const mark = MARK.exec(run)?.[0];
  if (mark === undefined || isQuoted(run, mark)) return null;
  const name = mark.replace(/^(?:\{\{|\$\{)\s*|\s*\}\}?$/g, '');
  // the words around the mark, not the mark: `${type}` is no talk of types
  return /^[A-Z0-9_]+$/.test(name) || SPEAKS_OF_MARKS.test(run.split(mark).join(' ')) ? null : { rule: 'placeholder-text', token: mark };
}

/** A key is dotted with three parts or more, or joined by underscores; nothing else stands in the run. */
const DOTTED = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9_]*){2,}$/;
const UNDERSCORED = /^[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*){2,}$/;
/** A word of a screen: a key of a translation names one, a column, a host or a package does not. */
const SCREEN_WORDS = ['title', 'subtitle', 'label', 'button', 'btn', 'message', 'msg', 'description', 'heading', 'placeholder', 'tooltip', 'cta', 'error', 'errors'];
const MORE_SCREEN_WORDS = ['header', 'footer', 'nav', 'menu', 'form', 'page', 'common', 'actions', 'action', 'link', 'text', 'submit', 'cancel', 'save', 'home', 'checkout', 'cart', 'settings', 'login', 'auth'];
/** How the name of a part of a program ends, and what the settings and the answers of one are kept in: no text of a screen. */
const PROGRAM_ENDS = ['handler', 'listener', 'callback', 'boundary', 'level', 'code', 'type', 'class', 'factory'];
const PROGRAM_PARTS = ['config', 'err', 'response', 'logging'];
/** The last part of a file or a host name. */
const FILE_OR_HOST = /\.(?:js|jsx|ts|tsx|mjs|cjs|json|ya?ml|toml|xml|html?|css|scss|md|txt|csv|pdf|png|jpe?g|gif|svg|webp|ico|zip|exe|sh|py|rb|go|rs|java|log|lock|env|com|org|net|io|dev|app|ai|co|uk|de|fr|eu|us|in|local|internal|example|test)$/i;
const PACKAGE = /^(?:com|org|net|io|java|javax|android)\./;

function translationKey(run: string): TextFault | null {
  const dotted = DOTTED.test(run);
  if (!dotted && !UNDERSCORED.test(run)) return null;
  if (dotted && (FILE_OR_HOST.test(run) || PACKAGE.test(run) || run.split('.').some((part) => /^[A-Z0-9_]+$/.test(part)))) return null;
  const words = run.split(/[._]|(?<=[a-z0-9])(?=[A-Z])/).map((word) => word.toLowerCase());
  const count = (known: readonly string[]): number => words.filter((word) => known.includes(word)).length;
  // an event (`checkout.session.completed`), a permission and a host hold one of the wider words too, so those count in
  // twos; a function (`my_error_handler`) holds a word of a screen, and a key ends with one
  // in a dotted key a part begins or ends with that word: `heroTitle`, `title_long`; `errorHandler` is a part of a program
  const isScreenPart = (part: string): boolean => {
    const of = part.split(/_|(?<=[a-z0-9])(?=[A-Z])/).map((word) => word.toLowerCase());
    return !PROGRAM_ENDS.includes(of.at(-1)!) && (SCREEN_WORDS.includes(of[0]!) || SCREEN_WORDS.includes(of.at(-1)!));
  };
  const parts = run.split('.');
  // `admin.config.title` is a key, so the name must begin with that part
  if (dotted && (PROGRAM_PARTS.includes(parts[0]!) || run.startsWith('app.config.'))) return null;
  const isKey = dotted ? parts.some(isScreenPart) || count(MORE_SCREEN_WORDS) > 1 : count(SCREEN_WORDS) > 0 && [...SCREEN_WORDS, ...MORE_SCREEN_WORDS].includes(words.at(-1) ?? '');
  return isKey ? { rule: 'translation-key', token: run } : null;
}

/** The fault of a run of visible text, or null. `loremPage`: the page is about lorem ipsum (`isAboutLorem`). */
export function textFault(run: string, about: { loremPage: boolean }): TextFault | null {
  if (run.length > MAX_RUN) return null;
  return rawValue(run) ?? placeholder(run, about.loremPage) ?? translationKey(run);
}
