---
'smokejumper': minor
---

Fewer false alarms and clearer findings on real sites.

New: a `layout` check points out a box that stays on the screen over text or a button, and content that runs into the block that follows it. It is a tip: it never fails a run.

Fixed:

- The accessibility scan no longer fetches your stylesheets a second time, so a strict content security policy no longer shows as a console error.
- One wide element that makes a page scroll sideways is reported once, by its cause, and not once for every element inside it or beside it. Nothing inside a fixed bar is blamed.
- A carousel with next and previous buttons, or one that snaps as you scroll, is no longer reported as clipped text.
- Low-contrast findings say the measured and the needed contrast.
- A sideways scroll also names a much wider cause, and says how many elements are alike.
- One Undo on the live page takes back an ignore entry of this and of the earlier version.

Behaves differently:

- A page over the load limit is loaded a second time, with GET and HEAD requests only and never at a sign-out or delete address. It fails the run only when it is over the limit both times; a slow request of that first load then warns.
- Accessibility problems that one change would fix (the same colour pair, or the same kind of element) are shown as one row. Entries you ignored before still apply; save an `everywhere` entry again within the next release.
- Some advisory accessibility findings are now of low severity, and `blob:` and `data:` addresses are no longer listed.
