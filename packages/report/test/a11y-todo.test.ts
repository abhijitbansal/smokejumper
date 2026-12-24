/**
 * "What to do" of an accessibility finding says what to change on the element: each rule with a title of its own has a
 * sentence of its own, and a contrast fault gets the ratio now, the ratio needed and a colour that reaches it.
 */
import { describe, expect } from 'vitest';
import { fc, it } from '@fast-check/vitest';
import type { Finding } from '@smokejumper/core';
import { whatToDo } from '../src/html/copy';
import { fixList } from '../src/html/tab-overview';
import { findingItem } from '../src/html/tab-findings';
import { finding, report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

/** WCAG 2 relative luminance and contrast, written here so that the colour the page suggests is checked by another hand. */
const channel = (hex: string, at: number): number => {
  const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
const ratioOf = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

/** A contrast finding whose check saw nothing that fades the text, unless `more` says otherwise. */
const contrast = (fg: string, bg: string, ratio: number, needed: number, more: Record<string, unknown> = { dimmedBy: [] }): Record<string, unknown> => ({
  ruleId: 'color-contrast',
  contrast: { fg, bg, ratio, needed, ...more },
});
const todoOf = (details: Record<string, unknown>): string => whatToDo('a11y', details.ruleId as string, details);

describe('the sentence of a rule', () => {
  it.each<[string, string]>([
    ['color-contrast', "Change the text's color or its background-color until the ratio is at least 4.5:1, or 3:1 for large text."],
    ['image-alt', 'Add an alt attribute to the <img> that says what the picture shows, or alt="" when it is only decoration.'],
    ['link-name', 'Put text inside the <a> that says where it goes, or add aria-label; for a link around a picture, give the <img> an alt.'],
    ['button-name', 'Put text inside the <button> that says what it does, or add aria-label to it.'],
    ['label', 'Add a <label> whose for attribute is the id of the field, or add aria-label to the field.'],
    ['select-name', 'Add a <label> whose for attribute is the id of the <select>, or add aria-label to the <select>.'],
    ['html-has-lang', 'Add a lang attribute to the <html> element, such as lang="en".'],
    ['document-title', 'Add a <title> element inside <head> that names the page.'],
    ['page-has-heading-one', 'Add one <h1> that names the page, or make its main heading an <h1>.'],
    ['heading-order', "Change the heading's tag to at most one level below the heading before it, such as <h3> after <h2>, and set its size with CSS."],
    ['landmark-one-main', "Put the page's main content inside one <main> element."],
    ['landmark-unique', 'Give each of the two parts an aria-label of its own, or keep only one of them.'],
    ['region', 'Move the content into <main>, <nav>, <header>, <footer> or another landmark element.'],
    ['meta-viewport', 'In <meta name="viewport">, remove user-scalable=no and any maximum-scale below 2.'],
    ['target-size', 'Make the link or button at least 24 by 24 CSS px with padding, min-width or min-height, or move its neighbours further away.'],
    ['link-in-text-block', 'Underline the link with text-decoration, or mark it in some other way than colour alone.'],
    ['list', 'Leave only <li> elements directly inside the <ul> or <ol>, and move anything else into an <li> or out of the list.'],
    ['listitem', 'Put the <li> inside a <ul> or an <ol>.'],
    ['frame-title', 'Add a title attribute to the <iframe> that says what it holds.'],
    ['nested-interactive', 'Move the inner control out of the outer one, so that no <button> or <a> holds another control.'],
    ['scrollable-region-focusable', 'Add tabindex="0" to the element that scrolls, or put a link or button inside it.'],
    ['aria-hidden-focus', 'Remove aria-hidden="true", or take the control out of the tab order with tabindex="-1" or disabled.'],
    ['aria-allowed-attr', "Remove the aria- attribute that the element's role does not allow, or change the element's role."],
    ['aria-required-attr', "Add the aria- attribute that the element's role needs, such as aria-checked on a checkbox."],
    ['aria-valid-attr-value', "Correct the value of the aria- attribute: an id it names must be on the page, and a word must be one the attribute takes."],
    ['aria-required-parent', 'Put the element inside the parent that its role needs, such as a tab inside an element with role="tablist"; when a plain element such as an <li> stands between them, give that one role="presentation".'],
    ['aria-required-children', 'Give the element the children that its role needs, such as elements with role="tab" inside a tablist; when they are there inside a plain element such as an <li>, give that one role="presentation".'],
    ['label-content-name-mismatch', 'Make the aria-label hold the text that shows on screen, best at its start, or remove the aria-label so that the visible text names the element.'],
    ['presentation-role-conflict', 'Remove role="none" or role="presentation", or remove what keeps the element from being decoration only: its tabindex and its aria- attributes.'],
    ['landmark-no-duplicate-banner', 'Keep one page banner: put the other <header> inside a <section> or an <article>, or remove its role="banner".'],
    ['landmark-banner-is-top-level', 'Move the banner out of the <main>, <nav> or other landmark that holds it, or remove its role="banner".'],
    ['aria-allowed-role', 'Remove the role attribute, or give that role to an element that may have it, such as a <div>.'],
    ['tabindex', "Set tabindex to 0, or remove it, so that the keyboard follows the order of the HTML."],
  ])('%s', (ruleId, sentence) => {
    expect(todoOf({ ruleId })).toBe(sentence);
  });

  it('names the help line of a rule with no sentence of its own', () => {
    expect(todoOf({ ruleId: 'aria-command-name', help: 'ARIA commands must have an accessible name' })).toBe(
      'Change the marked element or attribute until this holds: "ARIA commands must have an accessible name".',
    );
  });

  it.each<[string, unknown]>([['no help line', undefined], ['a help line that is no text', 7], ['an empty help line', '  ']])(
    'says to change what the rule names when the report holds %s',
    (_label, help) => {
      expect(todoOf({ ruleId: 'aria-command-name', help })).toBe('Change the element or attribute that the rule names until the rule passes. The how-to-fix link shows how.');
    },
  );
});

describe('the role that an ARIA rule names', () => {
  it.each<[string, string, string]>([
    ['aria-required-parent', 'tab', 'Put this role="tab" element inside an element with role="tablist"; when a plain element such as an <li> stands between them, give that one role="presentation".'],
    ['aria-required-parent', 'option', 'Put this role="option" element inside an element with role="listbox"; when a plain element such as an <li> stands between them, give that one role="presentation".'],
    ['aria-required-parent', 'menuitem', 'Put this role="menuitem" element inside an element with role="menu" or role="menubar"; when a plain element such as an <li> stands between them, give that one role="presentation".'],
    ['aria-required-children', 'tablist', 'Put elements with role="tab" inside this role="tablist" element; when they are there inside a plain element such as an <li>, give that one role="presentation".'],
    ['aria-required-children', 'table', 'Put elements with role="row" or role="rowgroup" inside this role="table" element; when they are there inside a plain element such as an <li>, give that one role="presentation".'],
  ])('%s of role %s', (ruleId, role, sentence) => {
    expect(todoOf({ ruleId, html: `<div role="${role}" class="x">` })).toBe(sentence);
  });

  it('claims no role for one it does not know, such as a name of Object', () => {
    expect(todoOf({ ruleId: 'aria-required-parent', html: '<div role="constructor">' })).toBe(todoOf({ ruleId: 'aria-required-parent' }));
  });
});

describe('a contrast fault', () => {
  // known pairs: on white, #767676 is the lightest grey that reaches 4.5:1 and #949494 the lightest that reaches 3:1
  it.each<[string, string, number, number, string]>([
    ['#777777', '#ffffff', 4.48, 4.5, 'The text is #777777 on #ffffff, 4.48:1, and it needs 4.5:1. Change its color to #767676, a darker shade that reaches it, or change the background-color.'],
    ['#aaaaaa', '#ffffff', 2.32, 3, 'The text is #aaaaaa on #ffffff, 2.32:1, and it needs 3:1. Change its color to #949494, a darker shade that reaches it, or change the background-color.'],
    ['#555555', '#000000', 2.82, 4.5, 'The text is #555555 on #000000, 2.82:1, and it needs 4.5:1. Change its color to #757575, a lighter shade that reaches it, or change the background-color.'],
  ])('of %s on %s gets the ratio, the need and the nearest shade', (fg, bg, ratio, needed, sentence) => {
    expect(todoOf(contrast(fg, bg, ratio, needed))).toBe(sentence);
  });

  // the check reads the colour after opacity and fill colour: a shade set as `color` would not be the shade on screen
  it.each<[string, string, Record<string, unknown>, string]>([
    ['an opacity fades it', '#808080', { dimmedBy: ['opacity'] }, ' An opacity below 1 fades it: raise the opacity, darken the text, or change the background-color.'],
    ['a fill colour paints it', '#808080', { dimmedBy: ['fill'] }, ' -webkit-text-fill-color paints it, so a new color changes nothing: darken the fill colour.'],
    ['both are at work', '#808080', { dimmedBy: ['opacity', 'fill'] }, ' An opacity below 1 fades it and -webkit-text-fill-color paints it: raise the opacity, or darken the fill colour.'],
    ['the report does not say what paints it', '#808080', {}, ' Darken the text, or change the background-color, until it does.'],
    ['the record is no list', '#808080', { dimmedBy: 'none' }, ' Darken the text, or change the background-color, until it does.'],
    ['the record names something unknown', '#808080', { dimmedBy: ['blur'] }, ' Darken the text, or change the background-color, until it does.'],
  ])('names no colour to set where %s', (_what, fg, more, rest) => {
    expect(todoOf(contrast(fg, '#ffffff', 3.94, 4.5, more))).toBe(`The text shows as ${fg} on #ffffff, 3.94:1, and it needs 4.5:1.${rest}`);
  });

  // what these paint is not what axe read, so not even the measured colours are named
  it.each<[string, string[], string]>([
    ['a filter', ['filter'], 'A filter on it or around it changes what shows'],
    ['a blend mode', ['blend'], 'A blend mode on it or around it changes what shows'],
    ['a backdrop filter', ['backdrop'], 'A backdrop-filter on it or around it changes what shows'],
    ['a clipped background', ['clip', 'fill'], 'A background-clip: text and a -webkit-text-fill-color on it or around it change what shows'],
    ['a colour animation', ['animation'], 'A running colour animation on it or around it changes what shows'],
    ['an opacity and a filter', ['opacity', 'filter'], 'An opacity below 1 and a filter on it or around it change what shows'],
  ])('names no colour at all where %s paints the text, only the ratio and the need', (_what, dimmedBy, cause) => {
    expect(todoOf(contrast('#aaaaaa', '#ffffff', 2.32, 4.5, { dimmedBy }))).toBe(
      `The text has 2.32:1 as the check read it, and it needs 4.5:1. ${cause}, so no colour is named: raise the contrast until the text on screen reaches that.`,
    );
  });

  // the way to the need, not which of the two colours is lighter now: black on #444444 reaches 2.2:1 only
  it.each<[string, Record<string, unknown>, string]>([
    ['the report does not say what paints it', {}, 'Lighten the text, or change the background-color, until it does.'],
    ['an opacity fades it', { dimmedBy: ['opacity'] }, 'An opacity below 1 fades it: raise the opacity, lighten the text, or change the background-color.'],
    ['a fill colour paints it', { dimmedBy: ['fill'] }, '-webkit-text-fill-color paints it, so a new color changes nothing: lighten the fill colour.'],
  ])('says to lighten where only a lighter shade reaches the need: %s', (_what, more, rest) => {
    expect(todoOf(contrast('#252525', '#444444', 1.57, 4.5, more))).toBe(`The text shows as #252525 on #444444, 1.57:1, and it needs 4.5:1. ${rest}`);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['the report does not say what paints it', {}, 'Raise the contrast between the text and the background-color until it does.'],
    ['an opacity fades it', { dimmedBy: ['opacity'] }, 'An opacity below 1 fades it: raise the opacity, or raise the contrast between the text and the background-color.'],
    ['a fill colour paints it', { dimmedBy: ['fill'] }, '-webkit-text-fill-color paints it, so a new color changes nothing: raise the contrast of the fill colour against the background-color.'],
    ['both are at work', { dimmedBy: ['opacity', 'fill'] }, 'An opacity below 1 fades it and -webkit-text-fill-color paints it: raise the opacity, or raise the contrast of the fill colour against the background-color.'],
  ])('says to raise the contrast where no shade of the text reaches the need: %s', (_what, more, rest) => {
    expect(todoOf(contrast('#777777', '#808080', 1.14, 7, more))).toBe(`The text shows as #777777 on #808080, 1.14:1, and it needs 7:1. ${rest}`);
  });

  it('says to lighten a faded text that is lighter than its background', () => {
    expect(todoOf(contrast('#555555', '#000000', 2.82, 4.5, { dimmedBy: ['opacity'] }))).toBe(
      'The text shows as #555555 on #000000, 2.82:1, and it needs 4.5:1. An opacity below 1 fades it: raise the opacity, lighten the text, or change the background-color.',
    );
  });

  it('offers a background for white or black text, since a designer changes the button before its white label', () => {
    const said = todoOf(contrast('#ffffff', '#777777', 4.48, 4.5));
    const text = /^The text is #ffffff on #777777, 4\.48:1, and it needs 4\.5:1\. Change the background-color to #767676, a darker shade that reaches it, or change its color to (#[0-9a-f]{6})\.$/.exec(said)?.[1];
    expect(text, said).toBeDefined();
    expect(ratioOf(text!, '#777777')).toBeGreaterThanOrEqual(4.5);
  });

  it('says to change the background when no shade of the text reaches the need', () => {
    expect(todoOf(contrast('#777777', '#808080', 1.14, 7))).toBe(
      'The text is #777777 on #808080, 1.14:1, and it needs 7:1. No shade of this text colour reaches it, so change the background-color too.',
    );
  });

  it.each<[string, unknown]>([
    ['a colour that is none', { fg: 'red', bg: '#ffffff', ratio: 2, needed: 4.5 }],
    ['a colour that holds markup', { fg: '#777777', bg: '"><img>', ratio: 2, needed: 4.5 }],
    ['a ratio that is no number', { fg: '#777777', bg: '#ffffff', ratio: '2', needed: 4.5 }],
    ['a need no text can have', { fg: '#777777', bg: '#ffffff', ratio: 2, needed: 400 }],
    ['nothing', null],
  ])('writes no colour of %s', (_label, value) => {
    expect(todoOf({ ruleId: 'color-contrast', contrast: value })).toBe(todoOf({ ruleId: 'color-contrast' }));
  });

  const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, '0')}`);

  it.prop([hex, hex, fc.constantFrom(3, 4.5)])('suggests only a colour that reaches the need, and always one', (fg, bg, needed) => {
    const said = todoOf(contrast(fg, bg, 1.5, needed));
    const suggested = /hange its color to (#[0-9a-f]{6})[,.]/.exec(said)?.[1];
    // at a need of 4.5 or less, black or white reaches it on every background
    expect(suggested).toBeDefined();
    expect(ratioOf(suggested!, bg)).toBeGreaterThanOrEqual(needed);
  });
});

describe('the sentence on the cards', () => {
  const faint = (id: string, needed: number, over: Partial<Finding> = {}): Finding =>
    finding({ id, source: 'a11y', groupKey: 'c'.repeat(64), selector: `#${id}`, gating: true, details: contrast('#999999', '#ffffff', 2.84, needed), ...over });

  it('states the need of the element on screen and reaches the highest need of the card, on the fix list and on Findings', () => {
    const ctx = ctxOf(report([faint('large', 3), faint('small', 4.5)]));
    const sentence = 'and it needs 3:1; other text of this card needs 4.5:1. Change its color to #767676, a darker shade that reaches both,';
    expect(textOf(fixList(ctx))).toContain(sentence);
    expect(textOf(findingItem(ctx, ctx.groups[0]!))).toContain(sentence);
    expect(textOf(findingItem(ctx, ctx.groups[0]!))).not.toContain('#949494');
  });

  it.each<[string, Record<string, unknown>]>([
    ['is faded', { dimmedBy: ['opacity'] }],
    ['was not read', {}],
  ])('names no colour to set on a card where one place %s, on any of its places', (_what, more) => {
    const other = faint('small', 4.5, { details: contrast('#999999', '#ffffff', 2.84, 4.5, more) });
    const ctx = ctxOf(report([faint('large', 4.5), other]));
    const said = `${textOf(fixList(ctx))} ${textOf(findingItem(ctx, ctx.groups[0]!))}`;
    expect(said).not.toContain('Change its color to');
    expect(said).toContain('The text shows as #999999 on #ffffff');
  });

  it('is the sentence of the element on screen where the places differ', () => {
    const tab = (id: string, role: string): Finding =>
      finding({ id, source: 'a11y', groupKey: 'p'.repeat(64), selector: `#${id}`, details: { ruleId: 'aria-required-parent', html: `<div role="${role}">` } });
    const ctx = ctxOf(report([tab('one', 'tab'), tab('two', 'option')]));
    const card = findingItem(ctx, ctx.groups[0]!);
    expect(card).toMatch(/<div data-of="one" data-slot="todo"><p data-field="todo">.*?role=&quot;tablist&quot;/);
    expect(card).toMatch(/<div data-of="two" data-slot="todo" hidden><p data-field="todo">.*?role=&quot;listbox&quot;/);
  });

  it('escapes what the report puts into the sentence', () => {
    const ctx = ctxOf(report([mustFix({ source: 'a11y', details: { ruleId: 'some-rule', help: '<img src=x onerror=1>' } })]));
    expect(fixList(ctx)).not.toContain('<img');
    expect(textOf(fixList(ctx))).toContain('until this holds: "<img src=x onerror=1>"');
  });
});
