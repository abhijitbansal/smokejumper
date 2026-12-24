/**
 * The accessibility rules the page words itself: a title in plain words (D446) and what to change. Every value of a finding
 * is input, so it is checked before it stands in a sentence, and the caller escapes the sentence.
 */
import type { Finding } from '@smokejumper/core';
import { openingTag } from '../component';
import { cutText } from '../escape';
import { isColour, shadeThatReaches } from './contrast';

/** The highest ratio two colours can have. */
const MOST_CONTRAST = 21;
/** A ratio with at most two decimals, as `fmtUnit` writes one; `parts.ts` reads `copy.ts`, which reads this module. */
const times = (ratio: number): string => String(Number(ratio.toFixed(2)));
/** The most characters of axe's help line in a sentence. */
const HELP_MAX = 120;

/** The titles of the most common axe rules in plain words, and what to change for each; any other rule is titled with axe's help text. */
export const A11Y_RULES: ReadonlyArray<readonly [rule: string, title: string, todo: string]> = [
  ['color-contrast', 'Text is hard to read against its background', "Change the text's color or its background-color until the ratio is at least 4.5:1, or 3:1 for large text."],
  ['image-alt', 'A picture has no text for screen readers', 'Add an alt attribute to the <img> that says what the picture shows, or alt="" when it is only decoration.'],
  ['link-name', 'A link has no name a screen reader can say', 'Put text inside the <a> that says where it goes, or add aria-label; for a link around a picture, give the <img> an alt.'],
  ['button-name', 'A button has no name a screen reader can say', 'Put text inside the <button> that says what it does, or add aria-label to it.'],
  ['label', 'A form field has no label', 'Add a <label> whose for attribute is the id of the field, or add aria-label to the field.'],
  ['select-name', 'A drop-down list has no name', 'Add a <label> whose for attribute is the id of the <select>, or add aria-label to the <select>.'],
  ['html-has-lang', 'The page does not say what language it is in', 'Add a lang attribute to the <html> element, such as lang="en".'],
  ['document-title', 'The page has no title', 'Add a <title> element inside <head> that names the page.'],
  ['page-has-heading-one', 'The page has no main heading', 'Add one <h1> that names the page, or make its main heading an <h1>.'],
  ['heading-order', 'The headings skip a level', "Change the heading's tag to at most one level below the heading before it, such as <h3> after <h2>, and set its size with CSS."],
  ['landmark-one-main', 'The page does not mark its main content', "Put the page's main content inside one <main> element."],
  ['landmark-unique', 'Two parts of the page have the same name', 'Give each of the two parts an aria-label of its own, or keep only one of them.'],
  ['region', "Some content is outside the page's marked parts", 'Move the content into <main>, <nav>, <header>, <footer> or another landmark element.'],
  ['meta-viewport', 'The page stops people from zooming in', 'In <meta name="viewport">, remove user-scalable=no and any maximum-scale below 2.'],
  ['target-size', 'A tap target is too small', 'Make the link or button at least 24 by 24 CSS px with padding, min-width or min-height, or move its neighbours further away.'],
  ['link-in-text-block', 'A link looks like the text around it', 'Underline the link with text-decoration, or mark it in some other way than colour alone.'],
  ['list', 'A list holds something that is not a list item', 'Leave only <li> elements directly inside the <ul> or <ol>, and move anything else into an <li> or out of the list.'],
  ['listitem', 'A list item is outside a list', 'Put the <li> inside a <ul> or an <ol>.'],
  ['frame-title', 'An embedded frame has no name', 'Add a title attribute to the <iframe> that says what it holds.'],
  ['nested-interactive', 'A control sits inside another control', 'Move the inner control out of the outer one, so that no <button> or <a> holds another control.'],
  ['scrollable-region-focusable', 'A scrolling box cannot be reached with the keyboard', 'Add tabindex="0" to the element that scrolls, or put a link or button inside it.'],
  ['aria-hidden-focus', 'The keyboard reaches something hidden from screen readers', 'Remove aria-hidden="true", or take the control out of the tab order with tabindex="-1" or disabled.'],
  ['aria-allowed-attr', 'An element has an ARIA setting it cannot use', "Remove the aria- attribute that the element's role does not allow, or change the element's role."],
  ['aria-required-attr', 'An element lacks an ARIA setting it needs', "Add the aria- attribute that the element's role needs, such as aria-checked on a checkbox."],
  ['aria-valid-attr-value', 'An ARIA setting has a value that does not work', 'Correct the value of the aria- attribute: an id it names must be on the page, and a word must be one the attribute takes.'],
  ['aria-required-parent', 'An element is outside the ARIA parent it needs', 'Put the element inside the parent that its role needs, such as a tab inside an element with role="tablist"; when a plain element such as an <li> stands between them, give that one role="presentation".'],
  ['aria-required-children', 'An ARIA widget lacks the elements it needs inside', 'Give the element the children that its role needs, such as elements with role="tab" inside a tablist; when they are there inside a plain element such as an <li>, give that one role="presentation".'],
];

/** What to change for rules that the page titles with axe's own help. */
const MORE_TODOS: ReadonlyMap<string, string> = new Map([
  ['label-content-name-mismatch', 'Make the aria-label hold the text that shows on screen, best at its start, or remove the aria-label so that the visible text names the element.'],
  ['presentation-role-conflict', 'Remove role="none" or role="presentation", or remove what keeps the element from being decoration only: its tabindex and its aria- attributes.'],
  ['landmark-no-duplicate-banner', 'Keep one page banner: put the other <header> inside a <section> or an <article>, or remove its role="banner".'],
  ['landmark-banner-is-top-level', 'Move the banner out of the <main>, <nav> or other landmark that holds it, or remove its role="banner".'],
  ['aria-allowed-role', 'Remove the role attribute, or give that role to an element that may have it, such as a <div>.'],
  ['tabindex', 'Set tabindex to 0, or remove it, so that the keyboard follows the order of the HTML.'],
]);

/** The roles that ARIA 1.2 asks to stand in one of these, and the roles it asks these to hold. */
const PARENT_ROLES: ReadonlyMap<string, readonly string[]> = new Map([
  ['tab', ['tablist']], ['option', ['listbox']], ['menuitem', ['menu', 'menubar']], ['menuitemcheckbox', ['menu', 'menubar']],
  ['menuitemradio', ['menu', 'menubar']], ['treeitem', ['tree']], ['row', ['table', 'grid', 'treegrid']], ['rowgroup', ['table', 'grid', 'treegrid']],
  ['cell', ['row']], ['gridcell', ['row']], ['columnheader', ['row']], ['rowheader', ['row']], ['listitem', ['list']],
]);
const CHILD_ROLES: ReadonlyMap<string, readonly string[]> = new Map([
  ['tablist', ['tab']], ['listbox', ['option']], ['menu', ['menuitem']], ['menubar', ['menuitem']], ['tree', ['treeitem']],
  ['table', ['row', 'rowgroup']], ['grid', ['row', 'rowgroup']], ['treegrid', ['row', 'rowgroup']], ['rowgroup', ['row']],
  ['row', ['cell', 'gridcell']], ['list', ['listitem']], ['feed', ['article']],
]);

const either = (roles: readonly string[]): string => roles.map((role) => `role="${role}"`).join(' or ');

/** The sentence that names the parent or the children of the element's own role, or null when its HTML names no role known here. */
function roleTodo(rule: string, html: unknown): string | null {
  const role = typeof html === 'string' ? openingTag(html)?.attributes.get('role') : undefined;
  const roles = role === undefined ? undefined : (rule === 'aria-required-parent' ? PARENT_ROLES : CHILD_ROLES).get(role);
  if (roles === undefined) return null;
  // the usual cause is a list item between the two, which hides the one from the other
  return rule === 'aria-required-parent'
    ? `Put this role="${role}" element inside an element with ${either(roles)}; when a plain element such as an <li> stands between them, give that one role="presentation".`
    : `Put elements with ${either(roles)} inside this role="${role}" element; when they are there inside a plain element such as an <li>, give that one role="presentation".`;
}

const isNeed = (value: unknown): value is number => typeof value === 'number' && value > 1 && value <= MOST_CONTRAST;

/** The words of `details.contrast.dimmedBy` and what a sentence calls each. */
const PAINT_NAMES = {
  opacity: 'an opacity below 1',
  fill: 'a -webkit-text-fill-color',
  filter: 'a filter',
  blend: 'a blend mode',
  backdrop: 'a backdrop-filter',
  clip: 'a background-clip: text',
  animation: 'a running colour animation',
} as const;
type Paint = keyof typeof PAINT_NAMES;

/** What the check saw painting the text in another colour than its `color`; null where the report does not say. */
function paintsOf(value: unknown): readonly Paint[] | null {
  return Array.isArray(value) && value.every((paint) => typeof paint === 'string' && Object.hasOwn(PAINT_NAMES, paint)) ? (value as Paint[]) : null;
}

/** After these the colours that the check read are not the colours that show, so no colour is named, not even a measured one. */
const repaints = (paints: readonly Paint[] | null): boolean => paints !== null && paints.some((paint) => paint !== 'opacity' && paint !== 'fill');

function repaintedTodo(paints: readonly Paint[]): string {
  const names = paints.map((paint) => PAINT_NAMES[paint]);
  const said = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const changes = names.length === 1 ? 'changes' : 'change';
  return `${said.charAt(0).toUpperCase()}${said.slice(1)} on it or around it ${changes} what shows, so no colour is named: raise the contrast until the text on screen reaches that.`;
}

/**
 * What to say where no colour may be named: the measured colour is the one on screen and not the one to set. A new `color`
 * would be faded again, or not show at all. `verb` is the way the text colour reaches the need, null where none does.
 */
function paintedTodo(paints: readonly Paint[] | null, verb: 'darken' | 'lighten' | null): string {
  if (paints === null) {
    return verb === null
      ? 'Raise the contrast between the text and the background-color until it does.'
      : `${verb === 'darken' ? 'Darken' : 'Lighten'} the text, or change the background-color, until it does.`;
  }
  const [opacity, fill] = [paints.includes('opacity'), paints.includes('fill')];
  const filled = verb === null ? 'raise the contrast of the fill colour against the background-color' : `${verb} the fill colour`;
  if (opacity && fill) return `An opacity below 1 fades it and -webkit-text-fill-color paints it: raise the opacity, or ${filled}.`;
  if (fill) return `-webkit-text-fill-color paints it, so a new color changes nothing: ${filled}.`;
  const faded = verb === null ? 'or raise the contrast between the text and the background-color' : `${verb} the text, or change the background-color`;
  return `An opacity below 1 fades it: raise the opacity, ${faded}.`;
}

/** The way to the need from here, which is not always away from the background: black on a dark grey reaches very little. */
function verbOf(fg: string, bg: string, needed: number): 'darken' | 'lighten' | null {
  const shade = shadeThatReaches(fg, bg, needed);
  if (shade === null) return null;
  return shade.direction === 'darker' ? 'darken' : 'lighten';
}

/** What to set where the text's `color` is what shows: the nearest shade of it, and for white or black text the background's too. */
function shadeTodo(fg: string, bg: string, needed: number, reached: string): string {
  const shade = shadeThatReaches(fg, bg, needed);
  const behind = /^#(000000|ffffff)$/i.test(fg) ? shadeThatReaches(bg, fg, needed) : null;
  if (behind !== null) {
    const text = shade === null ? '' : ` to ${shade.colour}`;
    return `Change the background-color to ${behind.colour}, a ${behind.direction} shade that reaches ${reached}, or change its color${text}.`;
  }
  if (shade === null) return 'No shade of this text colour reaches it, so change the background-color too.';
  return `Change its color to ${shade.colour}, a ${shade.direction} shade that reaches ${reached}, or change the background-color.`;
}

/** The sentence with the colours the check measured, or null when a part of the measure is missing or is none. */
function contrastTodo(measured: unknown): string | null {
  const { fg, bg, ratio, needed, cardNeeded, dimmedBy } = (measured ?? {}) as Record<string, unknown>;
  if (!isColour(fg) || !isColour(bg) || typeof ratio !== 'number' || !Number.isFinite(ratio) || !isNeed(needed)) return null;
  // large text needs less than small text does, and one card holds both: the advice must do for all of them
  const forAll = isNeed(cardNeeded) && cardNeeded > needed ? cardNeeded : needed;
  const paints = paintsOf(dimmedBy);
  const more = forAll > needed ? `; other text of this card needs ${times(forAll)}:1` : '';
  const need = `and it needs ${times(needed)}:1${more}.`;
  if (repaints(paints)) return `The text has ${times(ratio)}:1 as the check read it, ${need} ${repaintedTodo(paints!)}`;
  const shown = paints !== null && paints.length === 0 ? 'is' : 'shows as';
  const now = `The text ${shown} ${fg} on ${bg}, ${times(ratio)}:1, ${need}`;
  if (shown === 'is') return `${now} ${shadeTodo(fg, bg, forAll, forAll > needed ? 'both' : 'it')}`;
  return `${now} ${paintedTodo(paints, verbOf(fg, bg, forAll))}`;
}

/** What to change for a finding of `rule` with these `details`. */
export function a11yTodo(rule: string | undefined, details: Record<string, unknown>): string {
  const measured = rule === 'color-contrast' ? contrastTodo(details.contrast) : null;
  const named = rule === 'aria-required-parent' || rule === 'aria-required-children' ? roleTodo(rule, details.html) : null;
  const own = measured ?? named ?? A11Y_RULES.find(([id]) => id === rule)?.[2] ?? MORE_TODOS.get(rule ?? '');
  if (own !== undefined) return own;
  const help = typeof details.help === 'string' ? details.help.trim() : '';
  return help === ''
    ? 'Change the element or attribute that the rule names until the rule passes. The how-to-fix link shows how.'
    : `Change the marked element or attribute until this holds: "${cutText(help, HELP_MAX)}".`;
}

const neededBy = (f: Finding): number => {
  const needed = (f.details?.contrast as { needed?: unknown } | undefined)?.needed;
  return typeof needed === 'number' && Number.isFinite(needed) ? needed : 0;
};

const paintsOfFinding = (f: Finding): readonly Paint[] | null => paintsOf((f.details?.contrast as { dimmedBy?: unknown } | undefined)?.dimmedBy);

/**
 * The details that the sentence of `m` reads on a card of `members`. A contrast card is one colour pair: the colour it suggests
 * must reach the highest need of the card, and it suggests one only where the check read every place and found nothing that
 * paints the text.
 */
export function cardDetails(members: readonly Finding[], m: Finding): Record<string, unknown> {
  const details = m.details ?? {};
  if (details.ruleId !== 'color-contrast' || typeof details.contrast !== 'object' || details.contrast === null) return details;
  const paints = members.map(paintsOfFinding);
  const dimmedBy = paints.every((p) => p !== null) ? [...new Set(paints.flatMap((p) => p ?? []))] : undefined;
  return { ...details, contrast: { ...details.contrast, cardNeeded: Math.max(...members.map(neededBy)), dimmedBy } };
}
