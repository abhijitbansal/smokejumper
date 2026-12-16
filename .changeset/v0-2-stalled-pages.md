---
'smokejumper': minor
---

- A page that stops answering (a loop on its main thread that starts after load, or a page that makes every read of an object wait for ever) no longer hangs a check or reads as clean. The page pass closes the page and writes one warning that begins `the page did not answer a read within <n> s`. Every check that needs the page and could not finish (`overflow`, `a11y`, `broken-links`, `vitals`) is listed in `pages[].incomplete`, so the run exits 3 when nothing gates (1 when something does) and JUnit shows an error for that check. `perf` and `security` are advisory and are never listed because of a stall. A page that stalls only on its links, its size or a crop keeps exit 0. A check that is still running after 10 minutes on a page that answers is stopped and listed too, and one page pass waits at most 15 minutes for all its checks.
- Every string of `report.json` and of the request logs longer than 10,000 characters is cut after redaction and ends with `…[+<n> characters #<hash>]`. A reader that needs a very long URL finds only its first 10,000 characters.
- `report.json`: no key is added or removed, `schemaVersion` stays 1; the new causes of `pages[].incomplete` and the cut strings are in the migration notes of `docs/report-schema.md`.
