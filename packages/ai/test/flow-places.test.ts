// The words that keep several links of one name from being one choice: a step named so never takes one of them.
import { DESTRUCTIVE_WORDS } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { namesADeed } from '../src/flow-places';

describe('a step that names a deed', () => {
  it.each([
    'Delete',
    'Sign out',
    'log-out',
    'Unsubscribe me',
    'Remove',
    'Remove Ann',
    'Log me out',
    'Cancel subscription',
    'Close account',
    'Erase',
    'Move to Trash',
    'Revoke access',
    'Discard',
    'Clear all',
    'Löschen',
    'LÖSCHEN',
    // the same letter written as two characters
    'Löschen',
    'Supprimer',
  ])('is told from "%s"', (words) => {
    expect(namesADeed(`Click "${words}"`)).toBe(true);
  });

  it.each(['Open', 'Docs', 'Close menu', 'Cancel', 'Clear filters', 'Log in', 'Subscription', 'Account'])('is not told from "%s"', (words) => {
    expect(namesADeed(`Click "${words}"`)).toBe(false);
  });

  it('leaves the list of the signed-in guard as it was', () => {
    expect(DESTRUCTIVE_WORDS).toEqual(['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe']);
  });
});
