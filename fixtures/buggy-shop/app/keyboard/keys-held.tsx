'use client';

import type { KeyboardEvent } from 'react';

/** Keeps Tab and Shift+Tab inside: the focus goes to the other button of the two. */
function holdTab(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  buttons[document.activeElement === buttons[0] ? 1 : 0]!.focus();
}

export function KeysHeld({ first, second, dialog }: { first: string; second: string; dialog?: string }) {
  return (
    <div {...(dialog ? { role: 'dialog', 'aria-label': dialog } : {})} onKeyDown={holdTab}>
      <p>
        <button type="button">{first}</button>
      </p>
      <p>
        <button type="button">{second}</button>
      </p>
    </div>
  );
}
