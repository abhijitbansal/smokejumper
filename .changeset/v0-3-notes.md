---
'smokejumper': minor
---

- Run safety: a run that carries credentials never requests a logout or delete path, and `report.json` records what it skipped (`run.safety`). `crawl --auth <name>` and `crawl.auth` crawl signed in with one saved sign-in (`run.crawlAuth`). `auth from-chrome` has `--default-port` and names the other host when a sign-in lands on one.
- Slow rule: a page load or a finished request over 5 s warns and over 10 s fails the run, to the page's own origin or an `apiOrigins` origin; another company's server only warns. Streams are skipped, and a request with no answer warns and never fails. `perf.longRequests` exempts polling paths. The network idle wait is 10 s.
- The page limit of a crawl is reported (`run.crawl`) with how many more pages were found, and the counts everywhere say routes, screen sizes and checks apart.
- AI review: the pack lists problems first and names every route it left out, `review --variants <n>` shows more than one URL of a pattern route, an answer may say which pages it reviewed, and `review --not-run unattended|declined` records why no review ran. With nobody to ask, the review never runs. The summary and the pull request comment carry one AI review line.
- The skill asks once, before the first run, for the review and apart from it whether to draft specs for routes that have none; the review is offered after every QA run, with one yes per site that names its runs and its sign-in.
- Spec fields `summary`, `criticality` (`high`, `normal`, `low`), `tags` and `reviewed`. The AI review refreshes the tool-written fields of a draft spec in place; a change to an approved spec, to a field you wrote and to `flows` is a proposal that `smokejumper spec proposals` shows and `smokejumper spec accept` applies. `smokejumper plan --refresh` refreshes the specs no review covered, and `review --no-spec-refresh` leaves the spec files alone.
- A legend and `# from:` comments in a spec file say what each key is and who wrote it; first drafts carry them and `init` writes the legend.
- `--tag <tag>` on `run`, `review` and `plan --refresh` selects the specs that carry a tag.
- `report.html` is redesigned: a first screen that answers pass or fail, what to fix first, whether it is slow and whether an AI looked; four levels (Must fix, Should fix, Worth a look, Ignored) in the report, the terminal box, `summary.md` and the pull request comment; finding cards that say what to do for every rule; Routes as rows with a mark for each screen size; a Performance tab that says what is slow; a Network tab of problems only; a tab icon; dark mode and print. `report.json` has no schema change for it.
- The report shows the criticality of a route, its tags, its summary and the date of its last AI refresh, and a high criticality route comes first among equal fixes.
- The Performance tab says which pages got slower or heavier since the previous run, with the same pick and limits as `analyze`; the full comparison stays `analyze`'s.
- The terminal shows a banner, a live bar and a closing box on a terminal, with `NO_COLOR`, `FORCE_COLOR` and `SMOKEJUMPER_PLAIN`; pipes and CI get the plain lines of 0.2 unchanged.
- Every command that makes or reads a run writes a private run log in `~/.smokejumper/logs` (`logs.keep`, `SMOKEJUMPER_LOG_DIR`), and `smokejumper logs` lists the logs and shows the slowest passes.
- A run records the commit, the branch and whether the working tree had uncommitted changes (`run.git`, `run.gitReason`), and the version of the app under test (`run.app`, `app.version`, `SMOKEJUMPER_APP_VERSION`). The report marks a dirty tree and names both in its run details.
- A run id carries the short name of the computer, and the report is also written as `smokejumper-<computer>-<run id>.html` for sharing. `runIdHost: false` leaves the name out.
- The next release (0.4) is for performance history and trends: keeping the performance of past runs and comparing across many of them.
