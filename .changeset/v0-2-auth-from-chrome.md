---
'smokejumper': minor
---

- `smokejumper auth from-chrome <name>` saves the sign-in of your running Chrome into `auth.<name>.storageState`, for the app's origin and each `--origin` only. Chrome asks you to allow it; nothing of the session is printed. No setup script is needed.
- `auth from-chrome` keeps at most 64,000,000 bytes of cookies and storage per read; a larger sign-in is refused with `the sign-in is too large to save` (exit 1) and nothing is saved.
- `smokejumper auth login <name>` opens a browser window to sign in by hand and saves the state when you close it, for sites that refuse copied cookies.
- Both check the sign-in in the bundled Chromium before they save, and save nothing (exit 1) when the app still goes to its login page or answers 401 or 403. A state file that is already there is replaced only after that check passed.
- A page that lands on the login page with a state that has no `setup` script now says `Run smokejumper auth from-chrome <name> to sign in again.`
