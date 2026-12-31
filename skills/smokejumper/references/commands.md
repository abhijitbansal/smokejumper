# Smokejumper commands

<!-- Generated from the CLI's own --help by scripts/gen-skill-commands.ts. Do not edit by hand. -->

Run every command as `npx --no-install smokejumper <command>`, from the project (the folder of its config or one below it). A flag that is not listed here does not exist: the CLI exits 2 and lists the accepted ones.

## Contents

- [Global options](#global-options)
- [init](#init)
- [auth from-chrome](#auth-from-chrome)
- [auth login](#auth-login)
- [crawl](#crawl)
- [impact](#impact)
- [routes](#routes)
- [run](#run)
- [ci](#ci)
- [baseline](#baseline)
- [ignore](#ignore)
- [report](#report)
- [runs](#runs)
- [logs list](#logs-list)
- [logs show](#logs-show)
- [review](#review)
- [analyze](#analyze)
- [compare](#compare)
- [history](#history)
- [plan](#plan)
- [spec proposals](#spec-proposals)
- [spec accept](#spec-accept)
- [comment](#comment)
- [skills install](#skills-install)
- [skills status](#skills-status)

## Global options

```text
Usage: smokejumper [options] [command]

QA agent for web apps: crawl or spec-run an app and gate on code checks

Options:
  -V, --version               output the version number
  --config <file>             path to the config file, .yaml or .yml (default:
                              smokejumper.config.yaml or .yml in --cwd, or in a
                              folder above it, up to the one with .git)
  --cwd <dir>                 working directory (default: the current directory)
  --quiet                     print only the verdict and the report path
  --verbose                   print warnings and stack traces
  -h, --help                  display help for command

Commands:
  init [options]              write a starter config, the specs folder, an auth
                              setup stub and .gitignore lines (never overwrites)
  auth                        save a signed-in browser state for specs that set
                              auth, with no setup script
  crawl [options] <url>       crawl a site (same origin) and run the code
                              checks; no specs needed
  impact [options]            print the specs a git diff affects and why (no
                              browser, never fails a change)
  routes [options]            list every route the CLI can find, with its
                              sources and the spec that covers it
  run [options]               run code checks, flows and the advisory judge for
                              the specs in the config
  ci [options]                run a whole CI job as the ci block of the config
                              says: start the app, run the specs or a crawl,
                              stop the app
  baseline [options]          record the current findings so that later runs
                              fail only on new ones
  ignore [options] [ids...]   record findings to ignore in
                              smokejumper/ignore.json, take them back, or list
                              them; an ignored finding never fails a run
  report [options] [run]      open the HTML report of a run (prints its path
                              with --print, in CI, or when stdout is not a
                              terminal)
  runs [options]              list the runs in the runs directory, newest first
  logs                        read the run logs in your home folder
  review [options] [run]      write a review pack for a run: screenshots, page
                              text and what the code checks found, for an agent
                              to review like a manual tester
  analyze [options] [run]     compute network and performance statistics for a
                              run, compare them with an earlier run, and write a
                              pack for an agent to find anomalies
  compare [options] [run]     compare a run with an earlier one, print what is
                              new, fixed and slower, and draw the report again
                              with that comparison first
  history [options]           list the runs of the latest run's group (or site)
                              over time, or one route with LCP, CLS, INP and
                              transfer per screen size
  plan [options] [routes...]  draft a spec (status: draft) for each route that
                              has none; never overwrites an existing spec, but
                              --ingest corrects an untouched draft that the same
                              run wrote
  spec                        show or accept the spec edits that a review
                              proposed
  comment [options]           create or update the smokejumper comment on a pull
                              request from a report.json (token from
                              GITHUB_TOKEN)
  skills                      install the bundled agent skills into a project,
                              or check the installed copies
  help [command]              display help for command
```

## init

Once per project, from the app folder: writes the config and overwrites no file; `--ci` adds a workflow and the `ci` block ([ci.md](ci.md)). Below a project with a config it writes nothing (`--cwd .` does). `--print-config` prints it only.

```text
Usage: smokejumper init [options]

write a starter config, the specs folder, an auth setup stub and .gitignore
lines (never overwrites)

Options:
  --framework <name>        impact-map adapter: nextjs-app, astro, vite or
                            generic (default: detected from package.json and
                            app/)
  --print-config            print the starter config to stdout and write nothing
  --ci                      also write a GitHub workflow and the ci block of a
                            new config, from the files and scripts of the
                            project
  --on <pull_request|push>  when the workflow of --ci runs: on pull requests
                            (default), or on a push to the default branch
  -h, --help                display help for command
```

## auth from-chrome

Copies the user's Chrome sign-in to an auth state file; Chrome shows an Allow dialog. Only on the user's yes (a credential), also for `--origin` (a host the CLI names), `--default-port` and `--endpoint` (no dialog may show).

```text
Usage: smokejumper auth from-chrome [options] <name>

copy the sign-in of your running Chrome into an auth state's storageState file
(Chrome asks you to allow it)

Arguments:
  name                  a key of the config's auth

Options:
  --origin <origin>     also keep the cookies and localStorage of this origin
                        (repeat it for more)
  --endpoint <address>  Chrome's remote debugging port, or its ws:// or http://
                        address on this computer (default: Chrome's
                        DevToolsActivePort file)
  --default-port        when DevToolsActivePort gives no Chrome, use a browser
                        on port 9222; such a browser may copy with no Allow
                        dialog
  --base-url <url>      override baseURL from the config
  -h, --help            display help for command
```

## auth login

Opens a browser window for the user to sign in by hand and saves the state when they close it. For sites that refuse copied cookies. Needs a display: it exits 2 in CI.

```text
Usage: smokejumper auth login [options] <name>

open a browser window to sign in by hand, and save the state when you close the
window

Arguments:
  name               a key of the config's auth

Options:
  --origin <origin>  also keep the cookies and localStorage of this origin
                     (repeat it for more)
  --base-url <url>   override baseURL from the config
  -h, --help         display help for command
```

## crawl

For a page with no spec. `--dev-server`: dev server. Another origin than `baseURL`: anonymous, by its robots.txt; `--ignore-robots` only on the user's yes. `--auth <name>`: ask first (Signed-in crawl, in [SKILL.md](../SKILL.md)).

```text
Usage: smokejumper crawl [options] <url>

crawl a site (same origin) and run the code checks; no specs needed

Arguments:
  url                start URL

Options:
  --max-pages <n>    stop after this many pages (default 50)
  --viewports <w,w>  screen sizes, comma-separated: widths or names such as
                     phone, macbook-16 (default: the config's viewports)
  --dev-server       the target is a dev server: duplicate requests do not gate,
                     the perf audits that measure the build are skipped, and the
                     security check does not ask for a CSP or HSTS, a slow page
                     or request only warns
  --lighthouse       run Lighthouse on each route after the checks; needs the
                     lighthouse package; never gates
  --json             print report.json on stdout
  --project          use the project's specs, auth and baseline even when the
                     URL is not the config baseURL
  --auth <name>      use this saved sign-in (a key of the config's auth) for
                     every page
  --ignore-robots    crawl the pages that robots.txt leaves out too
  --run-id <name>    file this run under <runsDir>/<name>/, a named group of
                     runs (also SMOKEJUMPER_RUN_ID)
  --exclude <glob>   leave out the pages this path glob matches, such as
                     /admin/** (repeat it for more; adds to the config)
  -h, --help         display help for command
```

## impact

Run it first on a change: no browser, and with `--json` it prints the affected spec ids and the routes that have no spec.

```text
Usage: smokejumper impact [options]

print the specs a git diff affects and why (no browser, never fails a change)

Options:
  --base <ref>       git ref the change is compared with, such as origin/main
  --head <ref>       git ref with the change (default: HEAD plus the working
                     tree)
  --no-working-tree  leave out staged, unstaged and untracked changes (the
                     default with --head)
  --json             print the result as JSON
  -h, --help         display help for command
```

## routes

Lists every route the CLI can find and the spec that covers each; no browser unless `--crawl`. When `adapterCoverage` is `none`, read the router source and pass the routes to `plan --pack --routes-file`.

```text
Usage: smokejumper routes [options]

list every route the CLI can find, with its sources and the spec that covers it

Options:
  --json            print the result as JSON
  --crawl           also crawl from the base URL for linked pages (starts the
                    browser)
  --base-url <url>  with --crawl: override baseURL from the config
  -h, --help        display help for command
```

## run

The main check. `--changed --base <ref>` for a change, `--spec <id>` for one spec, `--tag <tag>` for tagged specs. No `--json`: read `report.json` in the run directory. `SMOKEJUMPER_RUN_ID_HOST=0` drops the user name from the run id.

```text
Usage: smokejumper run [options]

run code checks, flows and the advisory judge for the specs in the config

Options:
  --spec <glob>          only specs whose id or file matches this glob
  --tag <tag>            only specs that carry this tag (repeat it for more: a
                         spec with any of them runs; with --spec, a spec must
                         match both)
  --base-url <url>       override baseURL from the config
  --dev-server           the target is a dev server: duplicate requests do not
                         gate, the perf audits that measure the build are
                         skipped, and the security check does not ask for a CSP
                         or HSTS, a slow page or request only warns
  --lighthouse           run Lighthouse on each route after the checks; needs
                         the lighthouse package; never gates
  --json                 print report.json on stdout
  --no-model             never call the model: flows replay from the cache and
                         rules only, and the judge is skipped
  --no-judge             skip the advisory judge
  --changed              run only the specs the git diff affects (needs --base)
  --base <ref>           with --changed: the git ref the change is compared with
  --head <ref>           with --changed: the git ref with the change (default:
                         HEAD plus the working tree)
  --allow-empty          with --changed and --spec, --tag or an exclude: exit 0,
                         not 2, when they leave out every affected spec
  --run-id <name>        file this run under <runsDir>/<name>/, a named group of
                         runs (also SMOKEJUMPER_RUN_ID)
  --exclude <glob>       leave out the pages this path glob matches, such as
                         /admin/** (repeat it for more; adds to the config)
  --ci                   run as the ci block of the config says: the specs the
                         pull request affects, its checks, and a model only when
                         it asks for one
  --scope <changed|all>  with --ci: the specs the diff affects, or every spec
                         (wins over ci.scope)
  --checks <list>        with --ci: all, or check ids joined by commas (wins
                         over ci.checks)
  --ai <off|on>          with --ci: whether a model is called (wins over ci.ai)
  -h, --help             display help for command
```

## ci

A whole CI job from the `ci` block of the config: starts the app, runs the specs or a crawl, stops the app. `--print` shows the settings and does nothing else; without it the start command of the config runs, so read it first.

```text
Usage: smokejumper ci [options]

run a whole CI job as the ci block of the config says: start the app, run the
specs or a crawl, stop the app

Options:
  --print                         show the settings and where each comes from,
                                  and do nothing else
  --json                          print the result, or with --print the
                                  settings, as one JSON object on stdout
  --test <auto|specs|crawl|both>  what to run (wins over ci.test)
  --gate <on|off>                 off: findings do not fail the job (wins over
                                  ci.gate)
  --checks <list>                 all, or check ids joined by commas (wins over
                                  ci.checks)
  --scope <changed|all>           the specs the diff affects, or every spec
                                  (wins over ci.scope)
  --base <ref>                    the git ref the change is compared with
                                  (default: the base branch of the pull request)
  --ai <off|on>                   whether a model is called (wins over ci.ai)
  --no-judge                      skip the advisory judge
  --start <command>               the command that starts the app (wins over
                                  ci.app)
  --serve <folder>                a folder of ready pages to serve (wins over
                                  ci.app)
  --base-url <url>                the address to test (wins over ci.app.url and
                                  baseURL)
  --wait <seconds>                how long the app may take to answer (wins over
                                  ci.app.waitSeconds)
  -h, --help                      display help for command
```

## baseline

Only when the user asks: it records today's findings as known, so later runs fail only on new ones.

```text
Usage: smokejumper baseline [options]

record the current findings so that later runs fail only on new ones

Options:
  --spec <glob>     only specs whose id or file matches this glob; the other
                    routes keep their entries
  --crawl <url>     record what a crawl of this URL finds instead of running the
                    specs
  --project         with --crawl: use the project's specs, auth and baseline
                    even when the URL is not the config baseURL
  --base-url <url>  override baseURL from the config
  --dev-server      the target is a dev server: duplicate requests do not gate,
                    the perf audits that measure the build are skipped, and the
                    security check does not ask for a CSP or HSTS, a slow page
                    or request only warns
  --prune           also drop the entries of routes this run did not visit (a
                    complete run only: not with --spec)
  --run-id <name>   file this run under <runsDir>/<name>/, a named group of runs
                    (also SMOKEJUMPER_RUN_ID)
  --exclude <glob>  leave out the pages this path glob matches, such as
                    /admin/** (repeat it for more; adds to the config)
  -h, --help        display help for command
```

## ignore

Only when the user asks: `smokejumper ignore <id> --reason <why>` keeps a finding from failing runs (`--everywhere <id>`: on every page). Ids are `findings[].id`. `--list` shows them, `--undo <id>` takes one back.

```text
Usage: smokejumper ignore [options] [ids...]

record findings to ignore in smokejumper/ignore.json, take them back, or list
them; an ignored finding never fails a run

Arguments:
  ids                    ids of findings to ignore on their own page
                         (findings[].id of report.json)

Options:
  --everywhere <ids...>  ids of findings to ignore on every page
  --reason <text>        why they are ignored: one line of up to 200 characters;
                         required when adding
  --run <run>            the run the ids are from: a run id, <name>/<id>, a run
                         name or a run folder (default: the latest run)
  --undo <ids...>        take back the entries of these ids
  --list                 list what smokejumper/ignore.json ignores
  --json                 print the result as JSON on stdout
  -h, --help             display help for command
```

## report

Opens `report.html` for the user; `--print` prints its path only. `--zip` writes one zip to send, without traces: only when the user asks. Never run `--live`: it serves until Ctrl-C. Tell the user the command.

```text
Usage: smokejumper report [options] [run]

open the HTML report of a run (prints its path with --print, in CI, or when
stdout is not a terminal)

Arguments:
  run            a run directory, a run id, <name>, <name>/<id>, or "latest"
                 (default)

Options:
  --print        print the report path instead of opening it
  --live         serve the report on this computer until Ctrl-C, with a Save
                 button that writes smokejumper/ignore.json
  --zip [file]   write one zip of the run to send, without browser traces
                 (default: smokejumper-<run id>.zip here)
  --force        with --zip: write over a file that is there
  --with-traces  with --zip: add the browser traces, which hold the sign-in of
                 the test session
  --json         with --zip: print { file, bytes, files, leftOut }
  -h, --help     display help for command
```

## runs

Lists the runs on disk, newest first; `--json` is for you. A run filed under a run name is `<name>` (its latest) or `<name>/<run id>` to `report` and `review`.

```text
Usage: smokejumper runs [options]

list the runs in the runs directory, newest first

Options:
  --json       print the list as JSON on stdout
  --limit <n>  list at most this many runs (default 20)
  -h, --help   display help for command
```

## logs list

Lists the run logs in the user's home folder, newest first; `--json` is for you. A log is written by `run`, `crawl`, `baseline`, `plan`, `review`, `analyze` and `auth`.

```text
Usage: smokejumper logs list [options]

list the run logs, newest first

Options:
  --limit <n>  list at most this many (default 20)
  --json       print JSON on stdout
  -h, --help   display help for command
```

## logs show

Shows the passes of one run with their times: `--slowest <n>` for the slow pages, `--route <glob>` for one route. It reads a log; the findings are in `report.json`.

```text
Usage: smokejumper logs show [options] [run]

show the passes of one run log, with their times

Arguments:
  run             a run id, or latest (the default)

Options:
  --sort <key>    order the passes by time (default), duration or route
  --route <glob>  only passes whose route matches this glob
  --slowest <n>   only the n slowest passes, slowest first
  --json          print JSON on stdout
  -h, --help      display help for command
```

## review

No browser or model call: writes a pack and prints the cost of each level; show that and ask first (levels.md). `--level economy`; `--skip-unchanged`; `--judge-only`: invariants; `--ingest <file>` (`--check`: test); `--not-run <reason>`.

```text
Usage: smokejumper review [options] [run]

write a review pack for a run: screenshots, page text and what the code checks
found, for an agent to review like a manual tester

Arguments:
  run                 a run directory, a run id, <name>, <name>/<id>, or
                      "latest" (default)

Options:
  --max-pages <n>     review at most this many routes, the start page among them
                      (default 25)
  --widths <w,w>      screen sizes to review, comma-separated: widths or names
                      of the run's screens (default: the smallest and the
                      largest of the run)
  --variants <n>      offer up to this many URLs of a route that has several, 1
                      to 5 (default 1)
  --judge-only        write a pack of the invariants the run could not judge
                      with a model, with no routes to review
  --ingest <file>     attach an agent's answer file to the run's report as an
                      advisory review (replaces an earlier one), instead of
                      writing a pack; repeat it to merge several files
  --check             with --ingest: check the answer files, name each finding
                      and the likely repeats, and write nothing
  --no-visual         write no picture jobs (review/visual-<n>.md), which judge
                      the pictures of the pages
  --fresh             use no stored answer: write every picture job to be read,
                      also one that shows what an earlier run showed
  --model <name>      use a stored answer only when this model gave it, as
                      reviewer.model of the answer says (default: the newest)
  --level <name>      who reads: thorough (helpers on your strongest model) or
                      economy (helpers on a small one); you join what they found
                      (default: thorough)
  --max-pictures <n>  the most pictures one picture job holds, 12 or more, for a
                      host that takes only so many at once (default: no limit)
  --skip-unchanged    leave out the pages whose pictures and text are exactly
                      those an earlier review read; what it reported on them
                      stays in the report
  --not-run <reason>  record why no AI review ran (unattended or declined) in
                      the run's report, instead of writing a pack
  --no-spec-refresh   offer no spec to refresh in the pack, so an answer that
                      updates a spec is refused
  --tag <tag>         pack only the routes and invariants of the specs that
                      carry this tag, and offer only those specs to refresh
                      (repeat it for more: any of them)
  -h, --help          display help for command
```

## analyze

No browser or model call: it computes network and performance statistics for a run, compared with the previous run. `--print` lists the flags; without it, it also writes a pack for your own model, and `--ingest <file>` attaches your answer.

```text
Usage: smokejumper analyze [options] [run]

compute network and performance statistics for a run, compare them with an
earlier run, and write a pack for an agent to find anomalies

Arguments:
  run              a run directory, a run id, <name>, <name>/<id>, or "latest"
                   (default)

Options:
  --compare <run>  the run to compare with (default: the previous run of the
                   same group, else of the same command and base URL)
  --no-compare     do not compare with another run
  --print          print the flagged items, write stats.json and record the
                   counts in report.json, with no pack
  --ingest <file>  attach an agent's answer file to the run's report as an
                   advisory anomalies section (replaces an earlier one), instead
                   of computing statistics
  -h, --help       display help for command
```

## compare

No browser, model call or gate: it compares a run with an earlier one (findings new, fixed or still there, pages slower or faster) and redraws the report. `--with <run>` picks any past run and the choice is kept.

```text
Usage: smokejumper compare [options] [run]

compare a run with an earlier one, print what is new, fixed and slower, and draw
the report again with that comparison first

Arguments:
  run           a run directory, a run id, <name>, <name>/<id>, or "latest"
                (default)

Options:
  --with <run>  the run to compare with (default: the one the report would
                pick); the older of the two is always "then"
  --json        print the comparison as JSON on stdout
  -h, --help    display help for command
```

## history

Lists the runs of the latest run's group over time (`--limit <n>`, at most 200); `--route <route>` shows LCP, CLS, INP and transfer per screen size. It reads files only and never gates.

```text
Usage: smokejumper history [options]

list the runs of the latest run's group (or site) over time, or one route with
LCP, CLS, INP and transfer per screen size

Options:
  --route <route>  show LCP, CLS, INP and the transfer of this route for each
                   screen size, run by run
  --limit <n>      list at most this many runs, the latest included (default 20,
                   at most 200)
  --json           print the result as JSON on stdout
  -h, --help       display help for command
```

## plan

Drafts specs for routes with none. No model API key: `--pack <routes...>` or `--pack --routes-file <file>`, draft from the pack, then `--ingest <answer>`. `--refresh [routes...]` packs existing specs the same way; `--tag <tag>` picks specs.

```text
Usage: smokejumper plan [options] [routes...]

draft a spec (status: draft) for each route that has none; never overwrites an
existing spec, but --ingest corrects an untouched draft that the same run wrote

Arguments:
  routes                a path such as /checkout, or a full URL on the base
                        origin; with --pack several, a dynamic one as
                        <route>=<path>; with --refresh, the routes whose specs
                        to refresh

Options:
  --all                 crawl from the base URL and draft every route without a
                        spec
  --base-url <url>      override baseURL from the config
  --no-model            never call the model: write skeleton specs
  --pack                write the evidence for an agent's own model to draft the
                        specs from (no model call here), instead of drafting
  --refresh             write the pages of the specs that exist (or of the
                        routes given) for an agent's own model to refresh them
                        from (no model call here)
  --ingest <file>       validate the drafts (or, for a --refresh pack, the spec
                        updates) an agent wrote for a pack and write them
  --routes-file <file>  with --pack: a file with one route per line
  --tag <tag>           with --refresh: only the specs that carry this tag
                        (repeat it for more: any of them)
  --run-id <name>       with --pack or --refresh: file the pack run under
                        <runsDir>/<name>/ (also SMOKEJUMPER_RUN_ID)
  --exclude <glob>      leave out the pages this path glob matches, such as
                        /admin/** (repeat it for more; adds to the config)
  --format <format>     write every draft as a .md file or as an entry of
                        specs.yaml (default: specs.yaml); a draft has no flow,
                        its flows are a proposal (choices: "md", "yaml")
  -h, --help            display help for command
```

## spec proposals

Lists the spec edits a review proposed (an approved spec, a field the user wrote, a flow change) as now and proposed. It writes nothing. Show every one to the user.

```text
Usage: smokejumper spec proposals [options] [run]

list the spec edits a review proposed, each as now and proposed, with the
command that accepts it (never writes)

Arguments:
  run         a run directory, a run id, <name>, <name>/<id>, or "latest"
              (default)

Options:
  --json      print the result as JSON on stdout
  -h, --help  display help for command
```

## spec accept

Applies one proposal, only after the user said yes to what `spec proposals` showed; pass the digest from its `accept:` line as `--proposal`. A spec that changed since is refused, and `status` never changes.

```text
Usage: smokejumper spec accept [options] <run> <spec-id>

apply one proposed spec edit to the spec file, after the user said yes to what
spec proposals showed

Arguments:
  run                  a run directory, a run id, <name>, <name>/<id>, or
                       "latest"
  spec-id              the spec whose proposal to apply

Options:
  --proposal <digest>  the digest of the proposal, as spec proposals prints it
                       (required)
  -h, --help           display help for command
```

## comment

For CI: creates or updates the pull request comment from a `report.json`, and needs `GITHUB_TOKEN`. Run it only when the user asks.

```text
Usage: smokejumper comment [options]

create or update the smokejumper comment on a pull request from a report.json
(token from GITHUB_TOKEN)

Options:
  --report <file>          the report.json of a run (give it twice for the specs
                           and the crawl of one job)
  --missing <specs|crawl>  the part of a job with both that wrote no report: the
                           comment says so
  --repo <owner/name>      repository (default: GITHUB_REPOSITORY)
  --pr <n>                 pull request number (default: the GITHUB_EVENT_PATH
                           event)
  -h, --help               display help for command
```

## skills install

Only this project's `.claude/skills`, `.agents/skills`, `.claude/commands`, `.claude/agents` (`--dry-run`); no system setting, service or shell profile. Never add `--global` (home directory) or `--force` (replaces edits): the user runs those.

```text
Usage: smokejumper skills install [options]

copy the bundled skills into .claude/skills and .agents/skills, and the Claude
Code commands and reader agent into .claude/commands and .claude/agents (never
overwrites a file you edited)

Options:
  --agent <name>  the agents to install for: claude, agents or all (default:
                  "all")
  --global        install into the home directory (~/.claude/skills,
                  ~/.agents/skills), not the project
  --force         replace installed files that differ from the bundled ones
  --dry-run       print what would be written and write nothing
  -h, --help      display help for command
```

## skills status

Says whether the installed copy of this skill, its commands and its reader agent is current, outdated, modified or missing. Run it after the package is upgraded.

```text
Usage: smokejumper skills status [options]

compare each installed skill, command and agent with the bundled one: current,
outdated, modified or missing

Options:
  --json      print the result as JSON on stdout
  -h, --help  display help for command
```
