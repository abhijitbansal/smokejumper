---
'smokejumper': minor
---

- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files a run under `.smokejumper/runs/<name>/<timestamp>/`, so related runs stay together. Without it, runs keep the 0.1.0 layout.
- `smokejumper runs` lists the runs on disk, newest first.
- `report` and `review` take one run reference: a run id, a run name (its newest run), `<name>/<id>`, `latest`, or a folder path. A looked-up reference (`latest`, an id, `<name>`, `<name>/<id>`) never leads outside the runs folder; a folder path you type is read where it is.
- A top-level run folder you renamed by hand (such as `before-fix`) is no longer found by that name; give its folder path.
- `report.json` records `run.runName` and `run.command`.
