---
'smokejumper': minor
---

- `smokejumper init` writes every setting at its default, commented out, with a line that explains it. The file imports only a type, so it loads with nothing installed: in 0.3 `npx smokejumper init` followed by any command failed with `Cannot find package 'smokejumper'`. `init --print-config` prints the file and writes nothing.
- A command run in a subfolder finds the config of the project: the working directory first, then the folders above it up to the one that holds `.git`, only through folders and files you own. It prints `config: <path>` before it runs a file from above. **Changed:** a `crawl` started in a subfolder of a project that has a config now uses that config and its runs folder.
- `init` in a folder below a project that has a config writes nothing and names that config; `init --cwd .` still writes there.
- Every command that ends on a terminal says what you may want to do next, at most three lines on stderr. None with `--json`, `--quiet` or in CI, and `report:` stays the last line.
- `report.html` has a "Run setup" fold directly under the header: the config file, each setting and whether it differs from the default, the flags, the names of the environment variables, the commit, the branch and up to 30 uncommitted files with their status. The values of headers, credentials and keys are never stored. **Changed:** `report.json`, `--json` and the shareable page now name uncommitted files; `summary.md` and the pull request comment do not.
- `report.html` has a Compare tab: what is new, fixed, failing only now, slower and faster against any of up to 10 earlier runs, the settings that differ, and the history of the group. A problem is called fixed only when the later run looked for it; otherwise it is "not checked in this run".
- `smokejumper compare [run] --with <run>` compares any two runs and draws the report again with that comparison. `smokejumper history` lists the runs over time, and `--route` shows LCP, CLS, INP and transfer of one page. `run`, `crawl` and `baseline` print one `compare:` line when there is an earlier run.
- The Performance tab compares each page with the median of its own earlier runs, and "Since the previous run" lists the pages that got faster too.
- Six slash commands for Claude Code: `/smokejumper-setup`, `-qa`, `-crawl`, `-ai-review`, `-compare` and `-specs`, written by `skills install` (`/smokejumper:qa` and so on with the plugin). In any agent, `/smokejumper <job>` does the same. A command you edited is never overwritten.
- The skill asks its review question after `impact` has shown that something will run, and not before.
- `report.json` has new optional keys (`run.config`, `run.git.files`, `run.git.moreFiles`, `run.looked`, `pages[].unfinished`, `pages[].capped`); `schemaVersion` stays 1.
- Fixed: `latest` no longer points at a folder with no report after a plain `plan`; `logs <unknown>` names the wrong word; the run log lists only the options you typed; an unreadable `spec-proposals.json` is kept beside the new one; an earlier proposal is not lost when the list is full; `plan --ingest` of 200 drafts went from 10.8 s to 0.3 s (measured on one computer).
