// What the sign-in check says when the app sends the page to another host (no browser: the decision is a pure function).
import { describe, expect, it } from 'vitest';
import { offsiteRefusal, refusalSentence } from '../src/auth/verify';

describe('offsiteRefusal', () => {
  it.each([
    ['https://app.test', 'https://www.app.test/home?x=1', { why: 'moved', landed: 'https://www.app.test' }],
    ['https://www.app.test', 'https://app.test/', { why: 'moved', landed: 'https://app.test' }],
    ['http://app.test', 'https://app.test/', { why: 'moved', landed: 'https://app.test' }],
    ['https://app.test', 'https://login.idp.test/authorize?client_id=abc', { why: 'offsite', landed: 'https://login.idp.test' }],
    // two ports on one scheme are two apps, not a move (control for the same-site rule)
    ['http://127.0.0.1:3000', 'http://127.0.0.1:4000/x', { why: 'offsite', landed: 'http://127.0.0.1:4000' }],
  ])('offsiteRefusal(%s, %s) is %j', (baseURL, landedUrl, expected) => {
    expect(offsiteRefusal(baseURL, landedUrl)).toEqual(expected);
  });

  it('keeps no path, query, fragment or user info of the landing URL', () => {
    const refused = offsiteRefusal('https://app.test', 'https://u:pw@login.idp.test/authorize?state=xyz#frag');

    expect(refused).toEqual({ why: 'offsite', landed: 'https://login.idp.test' });
  });
});

describe('refusalSentence with a landing origin', () => {
  it.each([
    ['chrome', 'offsite', 'https://app.test', 'https://login.idp.test', 'it goes to https://login.idp.test, likely a sign-in there. If the user confirms that host is part of their sign-in, add --origin https://login.idp.test'],
    ['window', 'offsite', 'https://app.test', 'https://login.idp.test', 'it goes to https://login.idp.test, likely a sign-in there. If the user confirms that host is part of their sign-in, add --origin https://login.idp.test'],
    ['chrome', 'moved', 'http://app.test', 'https://app.test', 'the app answers at https://app.test, not at http://app.test: set baseURL to https://app.test'],
    ['window', 'moved', 'https://app.test', 'https://www.app.test', 'the app answers at https://www.app.test, not at https://app.test: set baseURL to https://www.app.test'],
  ] as const)('%s, %s names the landing origin and the cure', (source, why, origin, landed, part) => {
    const sentence = refusalSentence(source, why, origin, landed);

    expect(sentence).toContain(part);
    expect(sentence.startsWith(`not signed in to ${origin}: `)).toBe(true);
  });

  it('a move from https to http suggests no baseURL and says plain http', () => {
    const sentence = refusalSentence('chrome', 'moved', 'https://app.test', 'http://app.test');

    expect(sentence).toContain('the app answers at http://app.test over plain http: check the address');
    expect(sentence).not.toContain('set baseURL');
  });

  it('a move from http to https still suggests baseURL (control for the downgrade rule)', () => {
    expect(refusalSentence('chrome', 'moved', 'http://app.test', 'https://app.test')).toContain('set baseURL to https://app.test');
  });

  it('a move says nothing about signing in again: that is not the cure', () => {
    expect(refusalSentence('chrome', 'moved', 'http://app.test', 'https://app.test')).not.toMatch(/[Ss]ign in/);
  });

  // B5: a baseURL that goes through an identity provider --origin already keeps is refused too (the check never sends the sign-in
  // through another origin), and the sentence must not ask for an --origin that is there, nor for a sign-in that is not the cure
  it.each([
    ['chrome', 'not signed in to https://app.test: with the sign-in copied from Chrome it goes to https://login.idp.test, which --origin already keeps, but the check never sends the sign-in through a redirect to another origin: give --base-url a page of the app that does not redirect there'],
    ['window', 'not signed in to https://app.test: after the window closed it goes to https://login.idp.test, which --origin already keeps, but the check never sends the sign-in through a redirect to another origin: give --base-url a page of the app that does not redirect there'],
  ] as const)('%s: a landing on a kept origin says so, names --base-url, and neither asks for --origin nor for a sign-in', (source, sentence) => {
    expect(refusalSentence(source, 'offsite', 'https://app.test', 'https://login.idp.test', ['https://app.test', 'https://login.idp.test'])).toBe(sentence);
  });

  it('a landing on an origin that is not kept still asks to add --origin, when another origin is kept (control)', () => {
    const sentence = refusalSentence('chrome', 'offsite', 'https://app.test', 'https://login.idp.test', ['https://app.test', 'https://other.test']);

    expect(sentence).toContain('add --origin https://login.idp.test');
    expect(sentence).toMatch(/Sign in to it in Chrome, then run this again$/);
  });

  it('an offsite refusal still ends by telling the person to sign in and run again', () => {
    expect(refusalSentence('chrome', 'offsite', 'https://app.test', 'https://login.idp.test')).toMatch(
      /Sign in to it in Chrome, then run this again$/,
    );
    expect(refusalSentence('window', 'offsite', 'https://app.test', 'https://login.idp.test')).toMatch(
      /Sign in before you close the window, then run this again$/,
    );
  });
});
