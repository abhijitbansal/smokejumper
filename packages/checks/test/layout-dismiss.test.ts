/**
 * Which words on a control say that it puts a fixed box away. layout.browser.test.ts has the pages.
 */
import { describe, expect, it } from 'vitest';
import { isDismissName } from '../src/layout-scan';

describe('isDismissName', () => {
  it.each([
    'Close', 'close dialog', 'Close chat window', 'Dismiss', 'Dismiss this message', 'Hide banner', '×', '✕', 'X',
    'Accept', 'Accept all', 'Accept cookies', 'Accept & close', 'Allow all cookies', 'I agree', 'Yes, I accept', 'Agree and continue',
    'Reject all', 'Reject non-essential cookies', 'Decline', 'Necessary only', 'Use essential cookies only',
    'Got it!', 'OK', 'Okay', 'I understand', 'No thanks', 'No, thank you', 'Not now', 'Maybe later', 'Continue without accepting',
  ])('takes "%s" for a control that puts a box away', (name) => {
    expect(isDismissName(name)).toBe(true);
  });

  it.each([
    '', 'Subscribe', 'Details', 'Send', 'Buy now', 'Close account', 'Close the deal', 'Accept invitation', 'Reject request', 'Delete',
    'Hide password', 'Cookie settings', 'Start a project', 'OK, buy it', 'Closed tickets',
  ])('does not take "%s" for one', (name) => {
    expect(isDismissName(name)).toBe(false);
  });
});
