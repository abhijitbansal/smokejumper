---
'smokejumper': minor
---

- `smokejumper analyze [run]` reads the request log and the vitals a run already recorded (files only: no browser, no network, no model call) and writes `analysis/stats.json`: requests, transfer size, third-party share, status mix, duplicate and near-duplicate calls, endpoints and slowest and largest calls for each page pass.
- It flags outliers (a value more than 3 MADs from the median of the pages at the same width) and, against an earlier run, growth in transfer or LCP, endpoints that are new or gone, and a changed status mix. By default it compares with the previous run of the same group, else of the same command and base URL. `--compare <run>` names the run, `--no-compare` turns the comparison off, and `--print` prints the flagged items as a table and writes `stats.json` only.
- Without `--print` it also writes a pack for your coding agent (`pack.md`, `pack.json`, `anomalies.schema.json`). The agent writes an answer in which every anomaly cites a flag or a file, and `smokejumper analyze --ingest <file>` attaches it to the run as an advisory "Anomalies" section of `report.html`, `summary.md` and `report.json` (`analysis`). It never changes the exit code, `junit.xml` or the verdict of the run.
- A run from 0.1.0 (no sizes, no `run.command`) can be analyzed or used as the compare run: missing data is never read as 0 and flags nothing.
- The Smokejumper skill has a reference for the flow, `references/analyze.md`.
- `analyze` and `review` no longer write through a symbolic link in a run folder: a run that is a downloaded artifact cannot make them overwrite a file outside it. A link to a folder (`analysis`, `review`) is refused with exit 2; a link to a file is replaced by a regular file.
