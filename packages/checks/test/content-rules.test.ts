/**
 * The text rules of the `content` check: which run of visible text is a fault. A wrong alarm is the main danger, so for every
 * shape that fires there are look-alikes that must not.
 */
import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { isAboutLorem, textFault } from '../src/content-rules';

const fault = (text: string, loremPage = false) => {
  const found = textFault(text, { loremPage });
  return found === null ? null : [found.rule, found.token];
};

describe('raw-value', () => {
  it.each([
    ['undefined', 'undefined'],
    ['null', 'null'],
    ['NaN', 'NaN'],
    ['[object Object]', '[object Object]'],
    ['Invalid Date', 'Invalid Date'],
    ['$NaN', 'NaN'],
    ['-€ NaN', 'NaN'],
    ['NaN%', 'NaN'],
    ['NaN items', 'NaN'],
    ['Showing NaN results', 'NaN'],
    ['undefined undefined', 'undefined'],
    ['NaN / NaN', 'NaN'],
    ['Total: undefined', 'undefined'],
    ['Price: null', 'null'],
    ['Total: $NaN', 'NaN'],
    ['Status = undefined.', 'undefined'],
    ['Updated: Invalid Date', 'Invalid Date'],
    ['Delivered on Invalid Date', 'Invalid Date'],
    ['Shipping to [object Object]', '[object Object]'],
    ['Items: [object Object], [object Object]', '[object Object]'],
    ['Buy now for $undefined', 'undefined'],
    ['Hello, undefined!', 'undefined'],
    ['Welcome back, undefined', 'undefined'],
    ['Hi null', 'null'],
  ])('%s', (text, token) => {
    expect(fault(text)).toEqual(['raw-value', token]);
  });

  it.each([
    'The value is undefined until you set it',
    'Variables start as undefined.',
    'An absent key reads as undefined',
    'null and void',
    'Type: undefined behaviour',
    'Default: null',
    'Returns: undefined',
    'Returns: null if no user is found',
    'Open undefined.js',
    'File: undefined.js',
    'Host: null.example.com',
    'Version: 2.0.0-null',
    'NaN is a number',
    'How to fix Invalid Date in Safari',
    'Why you see [object Object]',
    'The string "[object Object]" comes from a plain object',
    'Result: "undefined"',
    'Comparing with `null`',
    '{ name: undefined }',
    'NULL',
    'Nan',
    'Hi Nan',
    'Banana',
    'Null Island',
    'Undefined behaviour',
    'invalid date range',
  ])('leaves %s alone', (text) => {
    expect(fault(text)).toBeNull();
  });
});

describe('placeholder-text', () => {
  it.each([
    ['Lorem ipsum dolor sit amet, consectetur adipiscing elit.', 'lorem ipsum'],
    ['Lorem ipsum', 'lorem ipsum'],
    ['Hello {{name}}', '{{name}}'],
    ['Signed in as {{ user.firstName }}', '{{ user.firstName }}'],
    ['{{ price | currency }}', '{{ price | currency }}'],
    ['Welcome ${username}!', '${username}'],
    ['Total: ${order.total}', '${order.total}'],
  ])('%s', (text, token) => {
    expect(fault(text)).toEqual(['placeholder-text', token]);
  });

  it.each([
    'What is lorem ipsum?',
    'Lorem ipsum is dummy text used by printers',
    'Generate lorem ipsum dolor as filler',
    'Use {{name}} to insert the name of the reader',
    'Template syntax: {{value}}',
    'Write "{{name}}" where the name goes',
    'Run ${HOME}/bin/setup',
    'Set {{API_KEY}} first',
    'Costs $ {5} or more',
    'A set {1, 2, 3}',
  ])('leaves %s alone', (text) => {
    expect(fault(text)).toBeNull();
  });

  it('is silent about lorem ipsum on a page that is about it, and nothing else', () => {
    expect(fault('Lorem ipsum dolor sit amet', true)).toBeNull();
    expect(fault('Hello {{name}}', true)).toEqual(['placeholder-text', '{{name}}']);
  });

  it.each([
    [['What is Lorem Ipsum?'], true],
    [['Lorem ipsum: where it comes from'], true],
    [['Lorem ipsum dolor sit amet'], false],
    [['Shop', 'Lorem ipsum dolor'], false],
    [['Shop'], false],
  ])('a page headed %j is about lorem ipsum: %s', (headings, about) => {
    expect(isAboutLorem(headings)).toBe(about);
  });
});

describe('translation-key', () => {
  it.each([
    'checkout.button.submit',
    'common.actions.save',
    'errors.form.required_field',
    'home.heroTitle.main',
    'checkout_button_submit',
    'account.settings.title',
    'checkout.cart.total',
    'nav.menu.home',
    'pages.home.title_long',
    'login.errorInvalid.password',
    'signup.error_email_taken.long',
    // a namespace of an admin page or a form, not a setting of a program
    'admin.config.title',
    'form.response.message',
  ])('%s', (text) => {
    expect(fault(text)).toEqual(['translation-key', text]);
  });

  it.each([
    'www.example.com',
    'api.internal.example',
    'shop.button.co.uk',
    'index.test.ts',
    'form.settings.json',
    'v1.2.3',
    '1.2.0',
    'java.util.List',
    'com.example.app.settings',
    'public.users.id',
    'john_doe_smith',
    'user_id',
    // an event, a permission, a host and a function: one word of a screen is no proof
    'checkout.session.completed',
    'user.settings.read',
    'login.acme.nl',
    'auth.acme.cloud',
    'my_error_handler',
    // a setting of a program: the word of a screen is a part of a longer name
    'app.config.errorHandler',
    'app.config.throwUnhandledErrorInProduction',
    'app.config.errorMessage',
    'err.response.data.message',
    'logging.level.error',
    'react.errorBoundary.fallback',
    'page_title_tag',
    'NODE_ENV',
    'process.env.NODE_ENV',
    'checkout.submit',
    'Press checkout.button.submit to go on',
    'e.g.',
    'U.S.A',
  ])('leaves %s alone', (text) => {
    expect(fault(text)).toBeNull();
  });
});

describe('a value after a label', () => {
  // the letters of the value count: `nan` and `Null` are words, and a word that holds `null` is none
  it.each(['nullable : nan', 'Nullable: NULL', 'Not NaN but null-safe: Nan'])('leaves %s alone', (text) => {
    expect(fault(text)).toBeNull();
  });
  it.each(['Total: NaN', 'Name: undefined', 'Nullable: null'])('is a fault in %s', (text) => {
    expect(fault(text)).toEqual(['raw-value', text.split(': ')[1]]);
  });
  it.each(['Default: null', 'returns: undefined', 'Type: null'])('leaves the documentation %s alone', (text) => {
    expect(fault(text)).toBeNull();
  });
});

describe('any text', () => {
  // words a person writes: none of them is one of the marks
  const words = fc.array(fc.constantFrom('the', 'order', 'total', 'is', 'ready', 'for', 'Ann', 'nan', 'nullable', '12', '€', '%', ':', '.', ',', '"'), { maxLength: 12 });

  prop.prop([words])('of ordinary words is no fault', (parts) => {
    expect(fault(parts.join(' '))).toBeNull();
  });

  it('that is very long is left alone and answered at once', () => {
    expect(fault(`${'NaN '.repeat(5000)}items`)).toBeNull();
    expect(fault(`${'a.'.repeat(20_000)}title`)).toBeNull();
  });

  // every `-` and every `$` here could belong to the value before it or to the one after it: a pattern that tries both
  // for each never ends, and nothing can stop it
  it.each(['NaN--', 'NaN - -', 'null $ ', 'null$ $', 'NaN % , -'])('that repeats %j to the longest length is answered at once', (unit) => {
    const text = `${unit.repeat(200).slice(0, 198)} x`;
    const start = performance.now();
    expect(fault(text)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it.each(['NaN, -NaN', 'NaN, +NaN', '$NaN – $NaN', 'NaN % / null items', 'Total: -$undefined | NaN%.', 'null--null'])('that lists values only is a fault: %s', (text) => {
    expect(fault(text)?.[0]).toBe('raw-value');
  });

  it.each(['NaNnull', 'NaN and null', 'NaN,', 'x: NaN x', 'Total: NaN: null'])('that is no list of values is left alone: %s', (text) => {
    expect(fault(text)).toBeNull();
  });
});
