import { describe, expect, it } from 'vitest';
import { ActionSchema, AssertionSchema, parseExpectRule, parseStepRule } from '../src/index';
import type { Action, Assertion } from '../src/index';

const clickAll = (name: string): Action[] => [
  { kind: 'click', target: { role: 'button', name } },
  { kind: 'click', target: { role: 'link', name } },
  { kind: 'click', target: { role: 'menuitem', name } },
  { kind: 'click', target: { role: 'tab', name } },
  { kind: 'click', target: { role: 'switch', name } },
  { kind: 'click', target: { role: 'checkbox', name } },
  { kind: 'click', target: { role: 'radio', name } },
  { kind: 'click', target: { text: name } },
];
const linkFirst = (name: string): Action[] => {
  const [button, link, ...rest] = clickAll(name);
  return [link!, button!, ...rest];
};
const press = (key: string): Action[] => [{ kind: 'press', key }];
const fillAll = (field: string, value: string): Action[] => [
  { kind: 'fill', target: { label: field }, value },
  { kind: 'fill', target: { placeholder: field }, value },
  { kind: 'fill', target: { role: 'textbox', name: field }, value },
  { kind: 'fill', target: { role: 'searchbox', name: field }, value },
];
const pickOption = (option: string): Action[] => [
  { kind: 'check', target: { role: 'radio', name: option } },
  { kind: 'click', target: { role: 'option', name: option } },
  { kind: 'select', target: { css: `select:has(option:text-is("${option}"))` }, value: option },
];
const selectIn = (field: string, option: string): Action[] => [
  { kind: 'select', target: { label: field }, value: option },
  { kind: 'select', target: { role: 'combobox', name: field }, value: option },
];
const tick = (kind: 'check' | 'uncheck', name: string): Action[] => [
  { kind, target: { role: 'checkbox', name } },
  { kind, target: { label: name } },
];
const goto = (path: string): Action[] => [{ kind: 'goto', path }];

describe('parseStepRule (D33)', () => {
  const table: Array<[string, Action[]]> = [
    // click, press and tap
    ['Click Place order', clickAll('Place order')],
    ['click place order', clickAll('place order')],
    ['Click on the Place order button.', clickAll('Place order')],
    ['Click the Submit Button', clickAll('Submit')],
    ['Tap Apply coupon', clickAll('Apply coupon')],
    ['Press Place order', clickAll('Place order')],
    ['Click "Add to cart"', clickAll('Add to cart')],
    ['Click “Add to cart”', clickAll('Add to cart')],
    ["Click 'Add to cart'", clickAll('Add to cart')],
    ['Click the "Save button"', clickAll('Save button')],
    ['Click the Home link', linkFirst('Home')],
    ['Click on Online help', clickAll('Online help')],
    // keys
    ['Press Enter', press('Enter')],
    ['press enter.', press('Enter')],
    ['Press the Escape key', press('Escape')],
    ['Press Tab', press('Tab')],
    ['Press ArrowDown', press('ArrowDown')],
    ['Press arrowup', press('ArrowUp')],
    ['Press ArrowLeft', press('ArrowLeft')],
    ['Press ArrowRight', press('ArrowRight')],
    ['Press Space', press('Space')],
    ['Press Backspace', press('Backspace')],
    // fill, enter and type
    ['Fill Email with a@b.co', fillAll('Email', 'a@b.co')],
    ['fill in the Email field with "a@b.co"', fillAll('Email', 'a@b.co')],
    ['Enter Email as a@b.co', fillAll('Email', 'a@b.co')],
    ['Type shoes into Search', fillAll('Search', 'shoes')],
    ['Type "red shoes" into the search field', fillAll('search', 'red shoes')],
    ['Enter 12 into the Quantity field.', fillAll('Quantity', '12')],
    ['Fill Notes with "Hello world."', fillAll('Notes', 'Hello world.')],
    ['Fill Notes with ""', fillAll('Notes', '')],
    ['Fill Notes with Ship with care', fillAll('Notes', 'Ship with care')],
    ['Type make it into a list into Notes', fillAll('Notes', 'make it into a list')],
    ['Fill "Ship with care" with yes', fillAll('Ship with care', 'yes')],
    // matches the fill pattern: the executor finds no single "shipping address" textbox and asks the model
    ['Fill shipping address with fixture data', fillAll('shipping address', 'fixture data')],
    // select
    ['Select Standard shipping', pickOption('Standard shipping')],
    ['select standard shipping.', pickOption('standard shipping')],
    ['Select the Express option', pickOption('Express')],
    ['Select "Ship from store"', pickOption('Ship from store')],
    ['Select "Express" in "Shipping method"', selectIn('Shipping method', 'Express')],
    ['Select "Pay in full" from Payment', selectIn('Payment', 'Pay in full')],
    ['Select Express from Shipping method', [...selectIn('Shipping method', 'Express'), ...pickOption('Express from Shipping method')]],
    ['Select Canada from the Country dropdown', [...selectIn('Country', 'Canada'), ...pickOption('Canada from the Country dropdown')]],
    ['Select Pay in full', [...selectIn('full', 'Pay'), ...pickOption('Pay in full')]],
    // a quote mark in the option is kept inside the string of the list's selector
    ['Select 12" pan', [...pickOption('12" pan').slice(0, 2), { kind: 'select', target: { css: 'select:has(option:text-is("12\\" pan"))' }, value: '12" pan' }]],
    // check and uncheck
    ['Check Terms', tick('check', 'Terms')],
    ['Tick the "I agree" checkbox', tick('check', 'I agree')],
    ['Check the Remember me box', tick('check', 'Remember me')],
    ['Uncheck Newsletter', tick('uncheck', 'Newsletter')],
    ['untick the newsletter checkbox.', tick('uncheck', 'newsletter')],
    // navigation
    ['Go to /cart', goto('/cart')],
    ['go to /checkout?step=2', goto('/checkout?step=2')],
    ['Open /orders', goto('/orders')],
    ['Visit "/blog/hello"', goto('/blog/hello')],
    ['Navigate to /about.', goto('/about')],
    ['Go to "/search?q=red shoes"', goto('/search?q=red shoes')],
    // a value may contain "and"; only a second instruction makes a step compound
    ['Fill Notes with salt and pepper', fillAll('Notes', 'salt and pepper')],
    ['Fill Notes with "a@b.co and Password with x"', fillAll('Notes', 'a@b.co and Password with x')],
  ];

  it.each(table)('%s', (step, expected) => {
    expect(parseStepRule(step)).toEqual(expected);
  });

  it('reads "Press <key>" as a key press and "Press <name>" as a click', () => {
    expect(parseStepRule('Press Enter')).toEqual([{ kind: 'press', key: 'Enter' }]);
    expect(parseStepRule('Press Place order')).toEqual(clickAll('Place order'));
  });

  it('returns only valid actions', () => {
    for (const [step] of table) {
      for (const action of parseStepRule(step) ?? []) {
        expect(ActionSchema.safeParse(action).success, `${step}: ${JSON.stringify(action)}`).toBe(true);
      }
    }
  });

  it.each([
    'Go to the cart page',
    'Go to //evil.example',
    'Go to https://evil.example/',
    'Open the menu',
    'Wait for the spinner to disappear',
    'Scroll down',
    'Double-click the row',
    'Hover over Account',
    'Click',
    'Press',
    'Fill Email',
    'Select',
    'Check',
    `Click ${'x'.repeat(201)}`,
    // compound steps: the first field or path would resolve uniquely and get the rest as its value
    'Fill Email with a@b.co and Password with secret',
    'Fill Email with a@b.co and the Password field with secret',
    'Fill Email with a@b.co then click Next',
    'Type a@b.co into Email and press Enter',
    'Go to /cart and click Checkout',
    'Go to /cart page', // an unquoted path is one token; quote a path with spaces
    '',
    '   ',
  ])('no pattern matches %j', (step) => {
    expect(parseStepRule(step)).toBeNull();
  });
});

const visible = (text: string): Assertion => ({ kind: 'visible', target: { text } });
const url = (pathIncludes: string): Assertion => ({ kind: 'url', pathIncludes });
const goesTo = (pathIncludes: string): Assertion => ({ kind: 'url', pathIncludes, anchored: true });

describe('parseExpectRule', () => {
  const table: Array<[string, Assertion[]]> = [
    ['shows "Order #"', [visible('Order #')]],
    ['Order confirmation page shows "Order #"', [visible('Order #')]],
    ['The page displays the text "Thank you"', [visible('Thank you')]],
    ['Cart contains “1 item”', [visible('1 item')]],
    ["Page shows 'Order #'.", [visible('Order #')]],
    ['URL contains /checkout/confirmation', [url('/checkout/confirmation')]],
    ['the url includes "/confirmation"', [url('/confirmation')]],
    ['URL contains /search?q=sale', [url('/search?q=sale')]],
    // a "#" part is kept: the comparison then includes the hash (D459)
    ['URL contains /sponsor/#tiers', [url('/sponsor/#tiers')]],
    ['goes to /#/cart', [goesTo('/#/cart')]],
    ['Goes to /checkout/confirmation', [goesTo('/checkout/confirmation')]],
    ['Redirects to /login.', [goesTo('/login')]],
    ['Redirects to /', [goesTo('/')]],
    ['Clicking Place order goes to /checkout/confirmation and shows "Order #"', [goesTo('/checkout/confirmation'), visible('Order #')]],
    ['shows "Order #" and URL contains /confirmation', [visible('Order #'), url('/confirmation')]],
    ['shows "Order #", and the URL contains /confirmation', [visible('Order #'), url('/confirmation')]],
    ['shows "Order #" and the page shows "Thank you"', [visible('Order #'), visible('Thank you')]],
    ['The cart badge shows "1"', [visible('1')]],
  ];

  it.each(table)('%s', (text, expected) => {
    expect(parseExpectRule(text)).toEqual(expected);
    for (const a of expected) expect(AssertionSchema.safeParse(a).success).toBe(true);
  });

  it.each([
    'Order confirmation page shows an order number',
    'shows "Order #" and the total is correct', // a clause the rules cannot check: leave all of it to the model
    // a subject must be a plain noun phrase, or it could hide a condition the assertions would drop
    'The total is right and shows "Thank you"',
    'Total equals $45 and shows "Thank you"',
    'Total equals $45 shows "Thank you"',
    'Shipping is added, then shows "Thank you"',
    'The "Thanks" banner shows "Order #"',
    'URL contains "Order"',
    'URL contains confirmation',
    'Page no longer shows "Error"',
    'Banner never shows "Sale"',
    'The total is correct',
    'shows ""',
    '',
  ])('returns null for %j', (text) => {
    expect(parseExpectRule(text)).toBeNull();
  });
});

describe('a click that says which of several it means', () => {
  it.each([
    ['Click "Start" (nth 2)', 'Start', 2],
    ['Click the Start button (nth 3).', 'Start', 3],
    ['Tap Start (NTH 1)', 'Start', 1],
  ])('reads %s', (step, name, nth) => {
    const alternatives = parseStepRule(step) ?? [];
    expect(alternatives.length).toBeGreaterThan(0);
    expect(alternatives.map((alt) => ('target' in alt ? alt.target : undefined))).toEqual(alternatives.map(() => expect.objectContaining({ nth })));
    expect(alternatives.at(-1)).toEqual({ kind: 'click', target: { text: name, nth } });
  });

  it('leaves a click without it as it was', () => {
    expect(parseStepRule('Click "Start"')?.at(-1)).toEqual({ kind: 'click', target: { text: 'Start' } });
  });
});

describe('(nth N) of a step that is no click', () => {
  it.each([
    ['Fill "Choose a date" with "1/1/2027" (nth 2)', { kind: 'fill', target: { label: 'Choose a date', nth: 2 }, value: '1/1/2027' }],
    ['Type "a@b.co" into the Email field (nth 3).', { kind: 'fill', target: { label: 'Email', nth: 3 }, value: 'a@b.co' }],
    ['Select "Red" from "Color" (nth 2)', { kind: 'select', target: { label: 'Color', nth: 2 }, value: 'Red' }],
    ['Check "Agree" (nth 2)', { kind: 'check', target: { role: 'checkbox', name: 'Agree', nth: 2 } }],
    ['Uncheck the Agree checkbox (nth 2)', { kind: 'uncheck', target: { role: 'checkbox', name: 'Agree', nth: 2 } }],
  ])('%s says which, and is no part of the value or the name', (step, first) => {
    const alternatives = parseStepRule(step) ?? [];
    expect(alternatives[0]).toEqual(first);
    expect(alternatives.every((alt) => 'target' in alt && alt.target !== undefined && 'nth' in alt.target)).toBe(true);
    expect(JSON.stringify(alternatives)).not.toContain('(nth');
  });

  it.each(['Press Enter (nth 2)', 'Go to /cart (nth 2)'])('%s names nothing that could be the second of several', (step) => {
    expect(parseStepRule(step)).toBeNull();
  });
});
