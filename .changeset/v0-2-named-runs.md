---
'smokejumper': minor
---

- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files a run under `.smokejumper/runs/<name>/<timestamp>/`, so related runs stay together. Without it, runs keep the 0.1.0 layout.
- `smokejumper runs` lists the runs on disk, newest first.
- `report` and `review` take one run reference: a run id, a run name (its newest run), `<name>/<id>`, `latest`, or a folder path. A reference never leads outside the runs folder.
- `report.json` records `run.runName` and `run.command`.
- The GitHub Action accepts a named run, sets `run-id` to `<name>/<id>`, and adds an `artifact-name` output.
