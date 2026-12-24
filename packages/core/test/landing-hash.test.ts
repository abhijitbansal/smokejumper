import { describe, expect, it } from 'vitest';
import { fc, it as propertyIt } from '@fast-check/vitest';
import { DEFAULT_LOGIN_PATHS } from '@smokejumper/spec';
import { classifyLanding, landedNote, landingFinding } from '../src/landing';
import { movedToExcluded } from '../src/left-out';

const base = 'http://127.0.0.1:3000';
const classify = (from: string, to: string, signedIn = false) => classifyLanding(`${base}${from}`, `${base}${to}`, { loginPaths: DEFAULT_LOGIN_PATHS, signedIn });

describe('classifyLanding between pages behind a hash', () => {
  it.each([
    ['/#/a', '/#/login'],
    ['/#/a', '/#!/sign-in'],
    ['/', '/#/login'],
    ['/app/#/a?x=1', '/app/#/auth?next=a'],
    ['/#/a', '/login'],
    ['/a', '/app#/login'],
  ])('reports %s sent to %s as a login redirect', (from, to) => {
    expect(classify(from, to)).toBe('redirected-to-login');
  });

  it.each([
    ['/#/login', '/#/login'],
    ['/#/login', '/#/login?next=%2Fa'],
    ['/#/a', '/#/a/'],
    ['/', '/#/'],
    ['/', '/#/home'],
    ['/login', '/login#/login'],
  ])('is no problem from %s to %s, signed in or not', (from, to) => {
    expect([classify(from, to), classify(from, to, true)]).toEqual([null, null]);
  });

  it.each([
    ['/#/a', '/#/b'],
    ['/#/a', '/'],
    ['/#/a', '/#top'],
  ])('is a landing elsewhere from %s to %s only for a spec that signs in', (from, to) => {
    expect([classify(from, to, true), classify(from, to)]).toEqual(['redirected-elsewhere', null]);
  });

  const path = fc.constantFrom('/', '/a', '/a/', '/login', '/b');
  const hash = fc.constantFrom('', '#top', '#login', '#!top');
  const address = fc.tuple(path, hash).map(([p, h]) => `${p}${h}`);

  propertyIt.prop([address, address, fc.boolean()])('reads no difference into a hash that names no page', (from, to, signedIn) => {
    expect(classify(from, to, signedIn)).toBe(classify(from.split('#')[0] as string, to.split('#')[0] as string, signedIn));
  });

  it('names the hash pages in the finding of a redirect', () => {
    expect(landingFinding('redirected-to-login', `${base}/#/a`, `${base}/#/login?next=a`).message).toContain('Page was redirected to the login page (/#/login)');
    expect(landingFinding('redirected-elsewhere', `${base}/#/a`, `${base}/#/b`).message).toContain('Page was redirected to another path (/#/b) instead of /#/a');
  });
});

describe('what a landing message names', () => {
  const token = '9f8e7d6c5b4a39281706';

  it('leaves a token in a route behind a hash out of every landing message', () => {
    const messages = [
      landingFinding('redirected-to-login', `${base}/#/invite/${token}`, `${base}/#/login/${token}`).message,
      landingFinding('redirected-elsewhere', `${base}/#/invite/${token}`, `${base}/#/b/${token}`).message,
      landingFinding('redirected-offsite', `${base}/#/invite/${token}`, `https://id.example/authorize/${token}`).message,
      landedNote(`${base}/#/invite/${token}`, `${base}/#/b/${token}`) as string,
    ];
    expect(messages.filter((message) => message.includes(token))).toEqual([]);
    expect(messages[3]).toBe('landed on /#/b/REDACTED instead of /#/invite/REDACTED; checked where it landed');
  });

  it('names no hash of another origin', () => {
    const { message } = landingFinding('redirected-offsite', `${base}/#/a`, 'https://id.example/authorize#/step/two');
    expect(message).toContain(`${base}/#/a landed on https://id.example/authorize`);
    expect(message).not.toContain('step');
  });

  it.each([
    ['/#/a', '/#/a/'],
    ['/a/', '/a'],
    ['/a', '/a#/x'],
  ])('notes nothing when %s ends on %s', (from, to) => {
    expect(landedNote(`${base}${from}`, `${base}${to}`)).toBeUndefined();
  });
});

describe('movedToExcluded between pages behind a hash', () => {
  const moved = (from: string, to: string, globs: string[]) => movedToExcluded(`${base}${from}`, `${base}${to}`, { globs, signedIn: false });

  it.each([
    ['/#/a', '/#/admin/users', '/admin/**', '/#/admin/users'],
    ['/', '/#/admin', '/admin', '/#/admin'],
    ['/#/a', '/#/admin', '/#/admin', '/#/admin'],
    ['/#/a', '/admin', '/admin', '/admin'],
  ])('leaves out %s that a script sends to %s, which %s names', (from, to, glob, where) => {
    expect(moved(from, to, [glob])).toBe(where);
  });

  it('is nothing for a move between hash pages that no glob names', () => {
    expect(moved('/#/a', '/#/b', ['/admin/**'])).toBeUndefined();
  });

  it('is nothing when only the hash query changed', () => {
    expect(moved('/#/a', '/#/a?tab=2', ['/a'])).toBeUndefined();
  });
});
