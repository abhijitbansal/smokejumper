---
"smokejumper": minor
---

**What can turn red:** a job of the Action in a repository with no approved spec crawls the app now. Before, it had nothing that could fail and passed untested. Set `ci.gate: false` to only report. Update Smokejumper in your project together with the Action: the new Action stops with exit code 2 when it finds an older one.

- **New: `smokejumper ci` runs the whole CI job from the config,** on GitHub and on your computer: it starts your app or serves a folder of HTML files, runs the specs, a crawl or both, and stops the app. `ci --print` shows every setting and where it comes from.
- **New in the `ci` block:** `test`, `gate` and `app` (`start`, `serve`, `url`, `waitSeconds`), so the workflow stays the same when your settings change.
- **New: CI for a site of plain HTML files.** With no `package.json` the Action brings its own Smokejumper, and nothing is added to your files.
- **New: one secret for any AI provider.** `SMOKEJUMPER_API_KEY` serves the provider that `model` names. AI stays off until `ci.ai: on`.
- **New: `init --ci` fills in the `ci` block of a new config,** report only at first, and `--on push` is for a repository without pull requests.
- **Changed: `init --ci` writes how the app starts into the config,** no longer into the workflow. A workflow you have keeps working: the inputs `start-command`, `base-url`, `mode` and `judge` win over the config. Two differences: `start-command` runs in the folder of the config, and `wait-timeout` takes 1 to 3600 seconds.
- **Changed: the comment has a part for the specs and one for the crawl** when a job runs both. `comment --report` can be given twice.
