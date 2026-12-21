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

// a past participle at the end of a word names a state (items that were deleted), not an action
it.each([
  '/api/deleted-items', '/deleted', '/Deleted_Items', '/api/deletedItems', '/DeletedItems', '/deleted.json', '/deactivated-accounts',
  '/unsubscribed', '/destroyed/42', '/dele%74ed-items', '/api/removed-items', '/orders/cancelled',
])('isDestructivePath is false for the state %s', (p) => expect(isDestructivePath(p)).toBe(false));

// the same letters where no word ends there are still the action
it.each([
  '/deleteDocument', '/DeleteData', '/DELETEDATA', '/delete-data', '/delete_draft', '/deletedraft', '/deleteditems', '/deactivateDevice',
  '/deleted-items/delete', '/unsubscribe-d',
])('isDestructivePath stays true for %s', (p) => expect(isDestructivePath(p)).toBe(true));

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

// a token split by separators never has 16 letters and digits in a row, yet it is as good as a password in a link
it.each([
  ['/unsubscribe/123e4567-e89b-12d3-a456-426614174000', '/unsubscribe/REDACTED'], // a UUID: the longest run is 12
  ['/unsubscribe/123E4567-E89B-12D3-A456-426614174000', '/unsubscribe/REDACTED'],
  ['/unsubscribe/jane.doe@example.com', '/unsubscribe/REDACTED'], // an email is personal data
  ['/unsubscribe/jane.doe%40example.com', '/unsubscribe/REDACTED'],
  ['/delete/Ab3d%2Bxy9Kq%2FZz0pLm4nQr8s', '/delete/REDACTED'], // base64 with its + and / percent-encoded
  ['/delete/Ab3-dxy_9Kq-Zz0p.Lm4nQr8s', '/delete/REDACTED'], // base64url with - _ and . inside
  ['/a/123e4567-e89b-12d3-a456-426614174000/delete', '/a/REDACTED/delete'], // only the token segment goes
])('maskPath(%s) masks the token that separators split: %s', (input, expected) => expect(maskPath(input)).toBe(expected));

it.each([
  '/blog/how-to-delete-my-account-quickly', // a long word slug has no digit and no mixed case: not a token
  '/users/42/delete',
  '/delete/2024-01-15', // a date
  '/unsubscribe/123e4567', // the first group of a UUID only
  '/account/delete',
  '/files/my_report_final_version/delete',
])('maskPath(%s) keeps a path that holds no token', (input) => expect(maskPath(input)).toBe(input));

it('maskPath cuts a long path of short segments at 200 characters', () => {
  expect(maskPath('/delete' + '/ab'.repeat(200)).length).toBe(200);
});

it('two paths that differ only in a token mask to the same text', () => {
  const [a, b] = ['a1b2c3d4'.repeat(4), 'e5f6a7b8'.repeat(4)].map((t) => maskPath(`/unsubscribe/${t}`));
  expect(a).toBe(b);
});
