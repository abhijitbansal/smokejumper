# Compare says when a run checked less (0.4.0, D419)

Approved by the owner on 2026-12-21: in 0.4.0, the full text of steps and rules in every report, highlight only (no gate).

## Why

The owner: "for compare it should highlight that it had reduced tests or other thing if it passes because people just excluded some routes or tests, we should compare the config and specs and their diff".

Measured on the rule of `1791d058` with made-up run records:

| Change between two runs | What Compare says today |
| --- | --- |
| The LCP budget is taken out of a spec, the page is as slow as before | "fixed" |
| The failing step of a flow is deleted, so the flow passes | "fixed" |
| A passing flow goes from 9 steps to 1 | nothing |
| A problem is still there but stopped failing the run (gate off, spec back to draft, accepted in the baseline) | "still there", nothing more |
| `exclude` grows from 20 to 60 globs, past the 200 characters a setting is stored with | no setting differs |
| Two of three routes are gone | "2 pages" with no names, and nothing in the closing `compare:` line |

## Goals and non-goals

- A reader of a PASS sees at once that it checked less, or judged more softly, than the run it is compared with, what exactly, and why.
- "Fixed" is said only when the later run still asked for the thing that failed.
- Not a gate: the verdict, the exit code and `junit.xml` never change. No new flag.
- Anti-goal: crying wolf. A run narrowed on purpose for one call (`--spec`, `--tag`, `--changed`) is stated in neutral words, and more coverage is good news in neutral words too.

## Approaches

1. **Record what the specs asked for in `report.json`** (picked by the owner, with the full text). Works in CI, for a downloaded report and with uncommitted edits.
2. Diff the files with git between the two commits. Needs the repository and a clean tree, and fails for a sent report.
3. Record counts only. Private, but cannot show which line went.

## What a run records (additive, optional; `schemaVersion` stays 1)

- `run.asked`: `{ specs: AskedSpec[], more: number }`. Every spec of the project that the run read, not only the ones it ran, sorted by id. `run` is `yes`, `not-chosen` (`--spec`, `--tag`, `--changed`) or `excluded`. Each has its route, its status, its screen widths when it sets them, its flows with steps and expectation, invariants, ignore and allow entries, budgets, and `digest`: a SHA-256 of the whole masked content, so that a text that was cut still reads as changed.
- Not recorded: `purpose`, `summary`, `tags`, `sources`, `notes`, `reviewed`, file paths. They do not decide what is checked.
- `run.config.settings[].items` and `moreItems`: the entries of a setting that is a list, each with its own cut, beside the one-line `value`.
- Absent for a crawl of another site (`run.anonymous`) and a run with no config; `items` is absent where a setting is stored as a count.
- Each text goes through the known secrets of the run (`scrub`), then `redactDeep`, then the cut. Limits: 300 specs, 30 flows a spec, 60 steps a flow, 60 invariants, 100 ignore entries, 300 characters a text, 200 items a setting, 500,000 characters for `run.asked` in all. Past the total, a spec keeps its id, route, run, status and digest and has `cut: true`.

## The rule

- A **budget** finding of the earlier run is `not-checked` (`why: 'spec'`) when the later run's spec of that route no longer has that budget, and `not-compared` when the budget differs or one of the runs did not record its specs.
- A **flow** finding is `not-checked` (`why: 'spec'`) when the step or expectation it failed at is no longer in that flow. It is read from `flows[].steps[].text` and `flows[].expect.text`, which every report has, so this also works against an older run.
- `gotAsFar`: a flow that finished with fewer steps than the earlier run got through did not get as far, so what was found on its way is `not-checked` (`flow`).
- The same holds in the other direction: a finding of a budget or a step that the earlier run did not ask for is "not seen before", not "new".

## What the comparison says (`ComparedRun.coverage`)

Five effects. `less` and `softer` are the warning; the others are neutral.

- **less**: a route, screen size, check, rule, spec, flow, step, expectation or invariant that is gone; a setting that makes the run look at less (`exclude`, `crawl.exclude`, `perf.longRequests` or `apiOrigins` entries, `crawl.maxPages` lower, a check or rule off, a screen gone, `model.judge` off).
- **softer**: a new ignore (config rule, spec entry), a budget raised or removed, a perf limit raised, a spec from approved to draft, `checks.a11y.gate` or `perf.gateBudgets` turned off, `--dev-server`, `--no-judge`.
- **narrowed**: specs not chosen by `--spec`, `--tag` or `--changed`.
- **more** and **stricter**: the reverse of the first two.

A route is given one cause, the first that holds: its page was left out by `exclude`; its spec was deleted; its spec was not chosen; the run stopped early; the page limit of the crawl; not known ("no longer found by the crawl"). A route that is gone and a spec that is gone are one change, not two. A setting whose effect is unknown is only listed among the settings that differ. A run that did not finish, or that is of another command or address, already says so in a note; then the headline is not drawn, because the lists compare unlike things.

Also: `softened`, the problems that are still there and no longer fail the run, with the cause where it is known (baseline, draft, setting), and `ignoredNow`, the problems ignored now, by name.

Diff of each changed spec: the lines taken out and put in, by part (flow and its steps in order, expectation, invariants, ignores, budgets, status, sizes). A reworded step is one line out and one in. Settings that are lists show the entries taken out and put in.

## What the reader sees

> **Passes now, but it checked less than the earlier run.** 3 routes were left out by `exclude`, the flow `checkout` lost 2 steps, and the LCP budget of `/cart` was removed.

- Wording by verdict: earlier FAIL and now PASS: "Passes now, but it checked less than the earlier run."; PASS and PASS: "Passes, but it checked less than the earlier run."; now FAIL or INCOMPLETE: "This run checked less than the earlier run." With only softer changes: "judged more softly" in place of "checked less"; with both: "checked less and judged more softly". At most 3 changes in the sentence, then "and 4 more".
- Compare tab: a marked block above the result sentence, then "What changed in what was checked" with the changes grouped by effect, the softened problems, and one expander per changed spec with its lines (`-` and `+` as text, not only colour). Without a script everything is on the page.
- Overview: one line beside the verdict with a link to Compare, only for less or softer against the run the page opens on.
- History: a "Checked" column (routes, flows, steps).
- `smokejumper compare`: the headline first, then `checked less:`, `judged more softly:`, `also changed:` and the spec lines, 5 rows each. `--json` has all of `coverage`.
- The closing `compare:` line of a run: ` ; checked less: 3 routes, 2 steps` at its end. It still prints nothing across tool versions.
- `summary.md`: the headline and up to 5 changes under the verdict. `comment` does the same when the report lies in the runs folder of the project; with a report that was copied elsewhere it has nothing to compare with and says nothing.
- A run without `run.asked`: "The earlier run did not record its specs, so a change of a spec does not show here." Never "unchanged".

## Safety

An earlier report is input (D270): `run.asked` is read through the schema with its limits, redacted, cut and escaped; a hostile report cannot make the diff slow (line diff on at most 60 lines a part, 300 specs) or put markup in the page. A step may hold typed text: the known-secret scrub and `redactDeep` apply, as for `flows[].steps[].text`, which reports hold since 0.1.

## Tests

Every change kind has a case that must show it and a near miss that must not. Also: the six rows of the table above; the same run against itself has no coverage change (property); swapping the runs turns less into more and softer into stricter (property); a 0.3 report on either side; hostile text; the 300-route size guard.

Amended by D423: the headline also counts each problem that failed the earlier run and is gone without being fixed.
