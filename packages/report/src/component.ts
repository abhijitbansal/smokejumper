/**
 * Whether two accessibility findings are of one component (D472): the key that two elements share when that is likely. It
 * errs to the side of two cards, because a card that joins two faults can be ignored as one.
 */
import type { Finding } from '@smokejumper/core';

/** An opening tag as `details.html` holds it, attribute by attribute, so that a cut one gives what is whole in it. */
const OPENING_TAG = /^<([a-z][a-z0-9-]*)(?=[\s/>])/i;
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;

/** How a tag ends; a cut one does not. */
const TAG_END = /\s*\/?>/y;

/** The attributes of the opening tag of `html` that are written whole, with the tag; null when it starts with no tag. `whole`: the tag is not cut. */
export function openingTag(html: string): { tag: string; attributes: Map<string, string>; whole: boolean } | null {
  const tag = OPENING_TAG.exec(html);
  if (tag === null) return null;
  const attributes = new Map<string, string>();
  let end = tag[0].length;
  ATTRIBUTE.lastIndex = end;
  for (let m = ATTRIBUTE.exec(html); m !== null; m = ATTRIBUTE.exec(html)) {
    attributes.set((m[1] as string).toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
    end = ATTRIBUTE.lastIndex;
  }
  TAG_END.lastIndex = end;
  return { tag: (tag[1] as string).toLowerCase(), attributes, whole: TAG_END.test(html) };
}

/** A class a style tool generated, known by its prefix: all after the prefix is its hash. */
const GENERATED_CLASS = /^(css|sc|jsx|jss|emotion|svelte)-.+$/;
/** The hash a CSS module puts after `__`: letters and digits with no separator, so `nav__item-1` keeps its word. */
const MODULE_HASH = /__(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{5,}$/;

/** A class without what differs from one instance to the next: its generated part and its numbers. */
const plainClass = (name: string): string => name.replace(GENERATED_CLASS, '$1-*').replace(MODULE_HASH, '__*').replace(/\d+/g, '*');

/**
 * How an element is built, as far as two cards of one rule are compared: its tag, type, role and classes, without numbers and
 * generated parts. Null when the finding does not show it: no HTML, a tag that is cut, whose classes may be past the cut, or
 * an element with no class and no role, of which the tag alone says nothing.
 */
export function shapeOf(f: Finding): string | null {
  const html = f.details?.html;
  const read = typeof html === 'string' ? openingTag(html) : null;
  if (read === null || !read.whole) return null;
  const { tag, attributes } = read;
  const classes = [...new Set((attributes.get('class') ?? '').split(/\s+/).filter(Boolean).map(plainClass))].sort();
  const role = attributes.get('role') ?? '';
  if (classes.length === 0 && role === '') return null;
  return JSON.stringify([tag, attributes.get('type') ?? '', role, classes]);
}

/** The syntax of utility classes: a variant, an arbitrary value, a fraction, a negative or an important one. */
const UTILITY_SYNTAX = /[:[\]()/!@]|^-/;

/** Class names that a library or a style tool writes on unrelated elements, by their first word. */
const LIBRARIES: ReadonlySet<string> = new Set('ant cds chakra css govuk mat mdc mui p slds usa'.split(' '));

/** The words that utility and framework classes are made of; a class of these words only says how it looks, not what it is. */
const COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    // layout
    'absolute align around aspect auto basis between block bottom box break center circle clamp clear col column columns '
    + 'contain container content cover display end evenly fit fixed first flex float flow fluid full grid grow half height '
    + 'hidden horizontal img inline inset inside items justify last left line max middle min none nowrap object offset order '
    + 'outside overflow place position relative resize responsive right row rows screen scroll self shrink size smooth snap '
    + 'space span start static sticky stretch stretched top vertical visible invisible visually width wrap wrapper '
    // text and colour
    + 'amber antialiased base black blue bold capitalize current cyan dark decoration ellipsis emerald font fuchsia gray green '
    + 'grey indent indigo inherit italic leading light lime lowercase medium muted neutral normal nums orange pink purple red '
    + 'rose semibold sky slate stone tabular teal text thin tracking transparent truncate underline uppercase violet weight '
    + 'white whitespace words yellow zinc '
    // rarer utility words
    + 'all allowed auto baseline body bold bolder color dashed disc dotted double extrabold extralight focusable inner keep '
    + 'lighter loose mono multiselect multiply pill placeholder plaintext pre relaxed sans serif snug solid thumbnail tight '
    + 'tighter wavy wide wider '
    // decoration, motion and state
    + 'active accent animate animation appearance backdrop big blend blur border brightness caret change checked collapse '
    + 'cursor danger default delay disabled divide drop duration ease events fade fill focus from gradient group hover info '
    + 'invalid isolate large linear mix not only opacity origin out outline peer pointer primary required ring rotate rounded '
    + 'scale secondary select shadow show skew small stroke success tiny touch transform transition translate valid validated '
    + 'via warning was will xxl '
    // what a framework calls a part
    + 'alert badge btn button card check checkbox control custom dropdown field floating form input item label link list menu '
    + 'modal nav navbar radio range switch table textarea toggle'
  ).split(' '),
);

/** A number, the `*` of one, a hash with digits, or a part too short to name anything. */
const isValue = (word: string): boolean => word.length <= 2 || /[\d*]/.test(word);

/**
 * A class that names a component of this app: two words or more, of which one is neither a utility nor a framework word
 * (`facet-box`, `FacetList_checkbox__x1y2z`). One word alone (`peer`, `input`, `swatch`) is taken for a utility.
 */
function namesComponent(name: string): boolean {
  if (UTILITY_SYNTAX.test(name)) return false;
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/).filter(Boolean);
  if (words.length < 2 || LIBRARIES.has(words[0] as string)) return false;
  return words.some((word) => !isValue(word) && !COMMON_WORDS.has(word));
}

/**
 * How the element of an accessibility finding is built: its tag, type, role and classes, and what else must be equal. An image
 * must show the same file. Another element needs a class that names a component, or else the same `name` up to its numbers:
 * a shared utility class says nothing. Null when it cannot be told: none of these, a cut before them, another check, or colour
 * contrast, whose cause is its colours.
 */
export function componentOf(f: Finding): string | null {
  const { ruleId, html } = f.details ?? {};
  if (f.source !== 'a11y' || typeof ruleId !== 'string' || ruleId === 'color-contrast' || typeof html !== 'string') return null;
  const read = openingTag(html);
  if (read === null) return null;
  const { tag, attributes } = read;
  const written = (attributes.get('class') ?? '').split(/\s+/).filter(Boolean);
  // a long number names an instance (`item-1041`); a short one names a style (`col-4`)
  const classes = written.map((name) => name.replace(/\d{3,}/g, '*')).sort();
  const name = attributes.get('name')?.replace(/\d+/g, '*') ?? '';
  const same = tag === 'img' ? (attributes.get('src') ?? '') : written.some(namesComponent) ? 'class' : name;
  if (same === '') return null;
  return JSON.stringify([ruleId, tag, attributes.get('type') ?? '', attributes.get('role') ?? '', classes, same]);
}
