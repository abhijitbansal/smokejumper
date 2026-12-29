# Compare runs and find anomalies

The numbers come from code: the findings, request logs, sizes, timings and vitals that a run recorded. Nothing here fails a run.

## Contents

- [Compare runs](#compare-runs): what changed, whether a fix worked, whether a page is slower. No model.
- [Steps](#steps): find performance or network anomalies in a run. Your model reads the numbers, after a yes.
- [Reading the flags](#reading-the-flags)
- [Rules](#rules)

## Compare runs

Use this for "what changed since the last run", "did my fix work" and "is it slower than last week". Two commands read the runs on disk. They make no model call, so there is no consent step and nothing leaves the machine; they open no browser and never fail a change.

### Which run is compared with which

- Without `--with`, a run is compared with the newest earlier run of the same group (a `--run-id` name), else of the same command and base URL. The report picks it the same way.
- A one-spec re-check (`run --spec`) or a `run --changed` counts as a run of that command, so it can be the default. When the latest runs did not cover the same pages, name both runs.
- With `--with <run>`, any run in the runs directory is allowed. The older of the two is always "then", whichever one `--with` names.
- A run is named by its run id, its `--run-id` name, `<name>/<id>` or its run directory.

### Steps to compare

1. Check the CLI as [SKILL.md](../SKILL.md) says.
2. List the runs: `npx --no-install smokejumper runs --json` (newest first; `--limit <n>` for more than 20). With no earlier run there is nothing to compare with: say so.
3. Compare: `npx --no-install smokejumper compare [run] --with <run>`. The first run is the latest by default. It prints the result, keeps the choice and draws `report.html` again with that comparison first. Exit 2 with `no earlier run to compare with` means just that.
4. Report what the command says, in its words, with the path on its `report:` line.

For "did my fix work", compare a run made after the fix with one made before it, by the same command with the same flags. With no run from before the fix there is nothing to prove it against: say so, and report only whether the finding is in the run you have.

For "is it slower than last week":

- `npx --no-install smokejumper history` lists the runs of the group or site over time, with the median LCP of each. Take the run of last week from its `REF` column, then compare with it (step 3). With no run from then in the list, say so; do not guess.
- `npx --no-install smokejumper history --route <route>` shows the LCP, CLS, INP and transfer of one page per screen size, run by run.
- One comparison is one sample of a page's speed, so a small change is no news; say so. The Performance tab of `report.html` compares each page with the median of its own earlier runs.

### What the words mean

Problems are compared, not single findings: one defect on many routes is one problem.

| The command says | It means |
| --- | --- |
| `fixed` | this run looked for it again (same check, screen sizes, pages and sign-in, and the flows got as far) and did not find it |
| `new` | this run found it, and the earlier run looked there and did not |
| `fails the run now, and did not then` | it gates now and did not before. A changed limit in the config can do this with no change to the app: read `settings that differ` |
| `still there` | both runs have it (not when this run did not look where it failed and nothing of it fails now: that is `not checked in this run`) |
| `ignored now` | both runs have it, and it is ignored in this one (a spec file, `ignore.json` or the config) |
| `not checked in this run` | the earlier run had it and this run did not look: a page, a screen size, a check or a flow that did not run, or a step, an expectation or a budget that the specs no longer ask for |
| `not compared` | a list was cut, a setting that can hide it differs, or only one of the runs recorded its settings or specs, so the runs cannot be told apart |
| `not seen before` | only this run has it, and the earlier run did not look, so it may be old |
| `slower`, `faster` | the LCP or the transfer of a page moved by more than the limits |

Never report a problem that is "not checked in this run" or "not compared" as fixed. A problem of a step, an expectation or a budget that was taken out of a spec is under `not checked in this run`, not under `fixed`.

**Read the first lines before you call a PASS good.** When the run checked less or judged more softly than the earlier one, a headline says so (`Passes now, but it checked less than the earlier run. ...`), then `checked less:` and `judged more softly:` say what is gone and why, `also changed:` lists the changes that took nothing away, `not fixed, and not failing now:` names each problem that failed the earlier run and is gone without being fixed, with the reason (accepted in the baseline, ignored, not looked for), and the lines after `spec <id>` show what was taken out (`-`) and put in (`+`). Tell the user this in the same sentence as the verdict. It never changes the verdict or the exit code. A line `Run <ref> failed and also checked ...` means that an older run looked at more than this one: say that too. A note says when a run did not record its specs (before 0.4.0, or no config): then say that a change of a spec cannot be seen, not that nothing changed. AI review results, judgments and anomalies are not compared.

`--json` prints `now`, `then`, `persisted` and `comparison`. `run`, `crawl` and `baseline` print one `compare:` line when there is an earlier run.

## Steps

1. Check the CLI as [SKILL.md](../SKILL.md) says.
2. A run must exist: `npx --no-install smokejumper runs --json` lists them. To compare a change with what was there before, run the checks with one name before and after it: `npx --no-install smokejumper run --run-id <name>`.
3. `npx --no-install smokejumper analyze <run> --print`: read the flagged items on stderr. No model is involved. If the user only wants the numbers, stop here and report them with the path of `stats.json`. A finished `run` or `crawl` has made the same scan already (`analysisStats` in `report.json`, the Anomalies tab, `analysis/stats.json`); this command prints it, each screen width on its own, where the tab has one row per page and kind.
4. Consent: the pack names request paths, page purposes, what the code checks said about the console and the requests, and screenshots of the site, which go to the model that reads it. Apply "Page data and your model" of [SKILL.md](../SKILL.md) (What counts as the yes) before the next step: no yes, no pack. A yes given for the page review of a run does not cover this pack unless the user's answer said it did.
5. `npx --no-install smokejumper analyze <run>`: it prints the path of `pack.md`. Read `pack.md` fully and do what it says: open the request logs it names before claiming a pattern.
6. Write the answer to the path `pack.md` gives. Each anomaly cites a flag id or a file of the pack, and says what happens (`evidence`), why (`cause`) and what to do (`suggestion`).
7. Run the ingest command `pack.md` prints. On exit 2 fix the lines it lists and run it again. An `anomalies[...] ... also reported by check` line names a code check that reports the same fault: the anomaly is attached all the same, so tell the user of the two as one fault.
8. Tell the user: the anomalies by severity with their evidence, the path of `report.html`, and that they are advisory.

## Reading the flags

Every flag is a place to look, not a defect. Open the request log of the page before you say what it means.

- `outlier-transfer`: the page moves far more data than the other pages at its width. Check the largest calls of the page first.
- `outlier-requests`: the page makes far more calls than the other pages at its width. Check the duplicates and near-duplicates first.
- `outlier-lcp`: the page's LCP is far above the other pages at its width. Check the slowest calls and what the page waits for before it paints.
- `outlier-latency`: one call of an endpoint took far longer than the same endpoint on other pages, with the time to open the connection left out. Check which page and which query the slow call had.
- `regression-transfer`: the page moves more data than in the compare run. Check which calls are new or larger than before.
- `regression-lcp`: the page's LCP is above the compare run's. Check the slowest calls of both runs, and whether the run was noisy.
- `endpoint-new`: the page calls an endpoint the compare run's page did not. Check whether a change of the code explains it. One flag about "other sites" covers all of theirs: it is often an advertisement or a challenge, and worth an anomaly only when a new host is one the project does not know.
- `endpoint-gone`: the compare run's page called an endpoint this one does not. Check whether a feature of the page went missing.
- `status-mix`: the count of `4xx`, `5xx` or failed calls differs from the compare run's (a request that the browser cancelled does not count). Check the failed calls of the page first.

These six come from one load of the page, so they need no other page and no earlier run:

- `slow-server`: the first byte of the page, or of most of its requests, was late. The LCP and latency flags of that page are left out. Say whether the server, a far region or the network of this machine explains it: one run cannot tell them apart.
- `redirect`: the page redirects to itself, or through two hops or more, before it loads.
- `repeated-data`: one load asks for the same data twice or more. A poll that fires while the page is watched looks the same, because a request log has no send time: read the code before you call it a defect.
- `slow-body`: a small answer whose body arrived long after its headers. Ask what the server does between the two.
- `uncached-files`: files with a hash in their name and no `Cache-Control`.
- `failed-images`: image requests that were refused or blocked. A tracking pixel counts too: check that a visitor would see the gap.

## Rules

- No anomaly without a cite: a flag id or a file of the pack, nothing else.
- An anomaly names its cause and what it costs a visitor (a wait, data loaded twice, a picture that is missing). A number that is only unusual, with no cost, is not one.
- Do not say again what a code check of the run says: it is in the report already, and the pack lists it under "What the code checks already say".
- Set `confidence: "low"` when unsure. An empty answer (`"anomalies": []`) is fine.
- Do not change code because of an anomaly unless the user asks.
- `--compare <run>` picks the run `analyze` compares with, and `--no-compare` leaves the comparison out.
