# Find anomalies in a run

The numbers come from code: the request logs, sizes, timings and vitals that a run recorded. Your model only reads them and explains likely problems, and nothing here fails a run.

## Steps

1. Check the CLI as [SKILL.md](../SKILL.md) says.
2. A run must exist: `npx --no-install smokejumper runs --json` lists them. To compare a change with what was there before, run the checks with one name before and after it: `npx --no-install smokejumper run --run-id <name>`.
3. `npx --no-install smokejumper analyze <run> --print`: read the flagged items on stderr. No model is involved. If the user only wants the numbers, stop here and report them with the path of `stats.json`. It also records what the code counted in `report.json` (`analysisStats`), so the QA flow runs it after every run: no model, nothing leaves the machine.
4. Consent: the pack names request paths, page purposes and screenshots of the site, which go to the model that reads it. Apply "Page data and your model" of [SKILL.md](../SKILL.md) (What counts as the yes) before the next step: no yes, no pack. A yes given for the page review of a run does not cover this pack unless the user's answer said it did.
5. `npx --no-install smokejumper analyze <run>`: it prints the path of `pack.md`. Read `pack.md` fully and do what it says: open the request logs it names before claiming a pattern.
6. Write the answer to the path `pack.md` gives. Each anomaly cites a flag id or a file of the pack.
7. Run the ingest command `pack.md` prints. On exit 2 fix the lines it lists and run it again.
8. Tell the user: the anomalies by severity with their evidence, the path of `report.html`, and that they are advisory.

## Reading the flags

Every flag is a place to look, not a defect. Open the request log of the page before you say what it means.

- `outlier-transfer`: the page moves far more (or far less) data than the other pages at its width. Check the largest calls of the page first.
- `outlier-requests`: the page makes far more (or far fewer) calls than the other pages at its width. Check the duplicates and near-duplicates first.
- `outlier-lcp`: the page's LCP is far above the other pages at its width. Check the slowest calls and what the page waits for before it paints.
- `outlier-latency`: one call of an endpoint took far longer than the same endpoint on other pages. Check which page and which query the slow call had.
- `regression-transfer`: the page moves more data than in the compare run. Check which calls are new or larger than before.
- `regression-lcp`: the page's LCP is above the compare run's. Check the slowest calls of both runs, and whether the run was noisy.
- `endpoint-new`: the page calls an endpoint the compare run's page did not. Check whether a change of the code explains it.
- `endpoint-gone`: the compare run's page called an endpoint this one does not. Check whether a feature of the page went missing.
- `status-mix`: the count of `4xx`, `5xx` or failed calls differs from the compare run's. Check the failed calls of the page first.

## Compare runs

Two commands read the runs on disk. They make no model call, so there is no consent step and nothing leaves the machine; they open no browser and never fail a change.

- `npx --no-install smokejumper compare [run] --with <run>` compares a run (the latest by default) with another (by default the one the report would pick as the previous run). It prints what is new, fixed, still there, slower and faster, and draws `report.html` again with that comparison first. The older of the two runs is always "then".
- `npx --no-install smokejumper history` lists the runs of the group or site over time (`--route <route>` adds the vitals of that route).

Report what the command says, in its words. A problem that is gone is "fixed" only when the later run looked for it: "not checked in this run" and "not compared" are never "fixed". One comparison is one sample of a page's speed, so a small change is no news; say so. AI review results are not compared.

## Rules

- No anomaly without a cite: a flag id or a file of the pack, nothing else.
- Set `confidence: "low"` when unsure. An empty answer (`"anomalies": []`) is fine.
- Do not change code because of an anomaly unless the user asks.
- `--compare <run>` picks the run to compare with, and `--no-compare` leaves the comparison out.
