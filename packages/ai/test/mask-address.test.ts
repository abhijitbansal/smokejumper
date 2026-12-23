// The address a model is told: its words stay, so that an assertion can name the page, and its tokens do not.
import { describe, expect, it } from 'vitest';
import { maskAddress } from '../src/mask-address';

const APP = 'http://app.test';
const TOKEN = '9f8e7d6c5b4a39281706';

describe('maskAddress', () => {
  it.each([
    `${APP}/docs/internationalization`,
    `${APP}/blog/2026-12-01-release-notes?page=2`,
    `${APP}/#/guides/getting-started-with-v2`,
    '/docs/internationalization',
  ])('leaves the words of %s', (address) => {
    expect(maskAddress(address)).toBe(address);
  });

  it.each([
    [`${APP}/invite/${TOKEN}`, `${APP}/invite/REDACTED`],
    [`${APP}/#/invite/${TOKEN}`, `${APP}/#/invite/REDACTED`],
    [`${APP}/users/first.last%40example.com/internationalization`, `${APP}/users/REDACTED/internationalization`],
  ])('hides the token or address in %s', (address, shown) => {
    expect(maskAddress(address)).toBe(shown);
  });
});
