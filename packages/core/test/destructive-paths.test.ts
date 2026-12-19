import { expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { DESTRUCTIVE_WORDS, isDestructivePath, maskPath } from '../src/destructive-paths';

it.each([
  '/logout', '/users/sign_out', '/Account/LogOff', '/account/delete', '/users/5/delete',
  '/logout.php', '/Delete-Account', '/sessions/destroy', '/log-out', '/SIGNOUT', '/sign-off/now',
  '/profile/deactivate', '/mail/unsubscribe', '/api/deleteAccount', '/logout/',
  '/Log%4Fut', '/users/sign%5Fout', // percent-encoded letters: the server decodes them
])('isDestructivePath is true for %s', (p) => expect(isDestructivePath(p)).toBe(true));

it.each([
  '/', '/blog/how-to-delete-x', '/undelete', '/products/signpost', '/settings', '/login',
  '/sign-in', '/logs', '/catalog', '/soft_delete', '/docs/log', '/sign', '/a%ZZb', '/100%', '',
])('isDestructivePath is false for %s', (p) => expect(isDestructivePath(p)).toBe(false));

prop.prop([fc.constantFrom(...DESTRUCTIVE_WORDS), fc.array(fc.constantFrom('-', '_', ''), { minLength: 12, maxLength: 12 })])(
  'isDestructivePath ignores letter case and - or _ inside a list word',
  (word, seps) => {
    const spelled = [...word].map((c, i) => (i % 2 ? c.toUpperCase() : c) + (i < word.length - 1 ? seps[i] : '')).join('');
    expect(isDestructivePath(`/a/${spelled}`)).toBe(true);
  },
);

it.each([
  ['/unsubscribe/' + 'a1b2c3d4'.repeat(4), '/unsubscribe/REDACTED'],
  ['/users/42/delete', '/users/42/delete'], // a short id stays
  ['/delete/' + 'x'.repeat(300), '/delete/REDACTED'],
])('maskPath(%s) is %s', (input, expected) => expect(maskPath(input)).toBe(expected));

it('maskPath cuts a long path of short segments at 200 characters', () => {
  expect(maskPath('/delete' + '/ab'.repeat(200)).length).toBe(200);
});

it('two paths that differ only in a token mask to the same text', () => {
  const [a, b] = ['a1b2c3d4'.repeat(4), 'e5f6a7b8'.repeat(4)].map((t) => maskPath(`/unsubscribe/${t}`));
  expect(a).toBe(b);
});
