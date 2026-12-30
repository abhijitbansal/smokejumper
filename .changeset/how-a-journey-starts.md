---
"smokejumper": patch
---

- Fixed: a journey no longer starts while the browser is still being cleared; the report says why it did not run.
- Fixed: the normal answer to a visitor who is not signed in (401) no longer fails the run after an earlier journey signed in, or because the first page of a journey posted something by itself, such as telemetry.
- Fixed: an error in the script of another site, such as an advertising tag, no longer brings that 401 back as advice.
- Fixed: a `Fill`, `Select`, `Check` or `Uncheck` step that finds two fields says how to write which one you mean, with `(nth 2)`.
- Fixed: a step such as `Click "Raise" (nth degree)` no longer makes the spec invalid.
- Changed: `(nth 2)` at the end of `expect`, and a number over 9999, now fail the spec. Before, they were read as words of it.
- Fixed: a form that a frame of the page sends no longer fails a later link to that site.
- Fixed: no warning about session storage after a journey whose page never loaded.
