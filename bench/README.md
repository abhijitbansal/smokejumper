# The benchmark

Every release of smokejumper is scored the same way: by `RUBRIC.md` (what counts) and `PROTOCOL.md` (how). Rubric 3 is the headline from 0.8.0 on (D657); rubric 1, the old total, and rubric 2 (D554) are printed under it for both builds. Read both files first. This page gives the steps. Nobody writes a new rubric for a release: only the owner changes one.

The scripts are here, and everything about the sites is in a private folder outside the repository: their names, their faults, the blind lists, the labels and the keys. Nothing of it goes into this repository, into a commit message or into a pull request (D450). The scripts refuse a private folder that lies inside any git repository.

They need Node 24 and no install. `node bench/bench.ts` lists the commands. Exit codes: 0 done, 1 something is missing or wrong, 2 the call was wrong.

## The private folder of one scoring

`scoring.json` names everything. Paths in it start at its own folder.

```json
{
  "rubric": 1,
  "sites": [{ "id": "alpha", "url": "https://alpha.example/start", "routes": ["/", "/about"], "exclude": ["/admin/**"] }],
  "repeats": ["alpha"],
  "builds": {
    "before": { "folder": "b098", "runs": "../../builds/0.9.8", "frozen": "../0.9.8/frozen-after.sha256" },
    "after": { "folder": "b099", "runs": "../../builds/0.9.9", "tool": "../../tools/0.9.9" }
  },
  "hide": [],
  "lists": "../../lists",
  "ledger": "../../ledger.json"
}
```

- `sites`: `baseURL` is the origin of `url` unless it is given.
- `repeats`: the sites whose AI part is done twice. The second run lies in `<folder>-repeat`; `repeat` in a build names another folder.
- `builds`: the runs of a site are in `<runs>/<site>/<folder>/`. The folder name must hold a digit, so that it can be hidden in a text. `frozen` is the seal that the scoring of the build before made of it. `tool` is the folder in which `npm install` put the packed build.
- `hide`: further words that would tell a reviewer the build, such as the name of a script that the notes of the build before mention, or the path of the skill copies. The folders named here are hidden without it.
- `lists`: the frozen blind lists, `<site>-A.md` and `<site>-B.md`, with their seal `<lists>.sha256` beside the folder.
- `ledger`: the labels of all earlier sittings. `ledger` writes the next one and its seal `<file>.sha256`.
- `smallCheck`: `true` for a small check (below). Left out for a scoring.

## Steps

`P` is the private folder of the scoring.

1. **Prepare.** Pack the build from its commit (`npm pack` in `packages/cli`) and install the file in a folder of its own, with the Playwright and Lighthouse versions of the build before. Copy its `skills/smokejumper` too: the site agents read that copy. Write `scoring.json`. Write the commit into a copy of `SETTLEMENT.md`.
2. **Crawl.** `node bench/bench.ts crawl P after`, then `node bench/bench.ts load P`. When a crawl is too slow, move both crawls of the site out of `runs/full`, outside the folder of the build and unread, and run `crawl` again for that site. When a site refused, in this step or a later one before the freeze, take it out of `sites` and `repeats` in `scoring.json`: it has no result, for either build. Do not run the nine sites and the unseen ones at the same time: each folder counts its own browsers, five at most.
3. **Packs.** `node bench/bench.ts pack P after`. This makes the copies of the repeat sites too. A pack that lacks a route is set aside; try once more later. When the page is gone for good, treat the site as one that refused.
4. **Site agents, stage 1.** One per site and one per repeat, with the start prompt below. Read their drafts when their last message is there: they may only read. Then `node bench/bench.ts accept P <site> after` (`after2` for a repeat). After a crash call it again.
5. **Site agents, stage 2.** The message below, to the same agent. Every reading is a new one: the brief makes each pack with `--fresh`, and `freeze`, `layout`, `unseen-layout` and `loop` refuse a review with an answer that the tool took from an earlier run. An agent with nothing to note leaves no `friction.md`: put an empty one there.
6. **Freeze.** `node bench/bench.ts freeze P before`, which checks the older build against its earlier seal (`frozen`; it says so when none is named), and `node bench/bench.ts freeze P after`. From here on neither the runs nor `scoring.json` may change, and `tool` runs nothing more in them.
7. **Lay out.** `node bench/bench.ts layout P`. It writes `review/` for the reviewers, with `steps.json` (the ten steps of rubric 2) and `blocked.json` (when an obstacle counts as real difficulty), and `lead/` for you, seals both, and stops when anything a reviewer reads still names a build. The summary of a report and the files packed in a copy for sharing are taken out. A setup note that quotes a message about `summary[...]` tells that one build writes a summary: reword such a note in `friction.md` before the freeze. Look at one report and at ten setup notes yourself all the same.
8. **What the sites have fixed.** One reader (Opus, medium) with `briefs/gone-reader.md`, `P/review` as R and the runs of the new build. The file is `P/lead/gone/gone.json`, `[]` when nothing is gone. Seal it before the labels: `node bench/bench.ts seal P gone`.
9. **Reviewers.** Two at the same time, with the reviewer prompt below. `node bench/bench.ts check P A` says what is missing in a file, a step of an obstacle or the label of an idea included; send that back to the reviewer and change nothing yourself.
10. **Seal, then show the summary.** `node bench/bench.ts seal P A` and `node bench/bench.ts seal P B`. `layout` says whether a build writes a summary on top of its report. It is taken out of `review/`, so the reviewers must not have seen it until now. Then `node bench/bench.ts show P`, the message below to the same two reviewers, `check` as before, and `node bench/bench.ts seal P shown-A` and `node bench/bench.ts seal P shown-B`.
11. **Score.** `node bench/bench.ts score P`. It refuses while the second answers are missing, and prints them beside the score, with rubric 2 and the usability ideas. The figures are also in `P/lead/figures.json`. When a step of rubric 2 has no command in a log, it names the agent and the step, gives that build no figure of rubric 2 and ends with 1; rubric 1 is printed all the same.
12. **Settle.** Fill in the settlement. Then `node bench/bench.ts ledger P <new file>` for the next scoring, and keep the runs, with pictures and report pages, because the next scoring judges this build again.

The unseen sites have a folder and a `scoring.json` of their own, without `builds.before`, `repeats`, `lists` and `ledger`, and with empty `routes`. Steps 2 to 6 are the same, without `load` and without `freeze P before`. Then `unseen-layout`, two reviewers, `seal`, `unseen-score`. When a link answered 429 in the crawl, `pack` stops: write `"crawlOnly": true` beside the site. It gets no further request, its agent does stage 1 without PACK and drafts nothing, and its crawl is judged alone.

## The loop between two releases

It says what a build that no sitting has judged would get for parts 1 to 5, from the labels of the last sealed scoring, and where every lost point goes (D639). It is no score and nothing of it is published.

1. **A folder** `P/loops/<name>/` with a `scoring.json`: the sites, `builds.before` (the new build of the last scoring), `builds.after` (the build to look at), `hide`, and `judged`: the folder of that sealed scoring. No repeats.
2. **The runs of the new build**, two crawls and the reviewed journeys a site, as in a scoring. A change of the report or of the AI review needs no crawl: copy the frozen runs and attach the answers again.
3. `node bench/bench.ts loop P/loops/<name>`. It ends with 1 and gives no total while a finding has no label; those are in `ask/<site>/`, with old findings mixed in unmarked.
4. **A fresh reader** a site, with `briefs/loop-reader.md`, writes `answers/<site>.json`. `node bench/bench.ts learn P/loops/<name> <site>` takes it in once and says how often the reader agrees with the sealed labels, and whether they are kinder or stricter. A reader who is far off is not used: the labels are then taken out of `learned/` by hand, and a new reader asked.
5. **Part 4** cannot be looked up. Two fresh readers judge the old and the new report of the same findings side by side, without names; their answers on the new one go into `clarity.json` (`{site: {A: [5 numbers], B: [5 numbers]}}`). Until then the old answers stand in, and the print says so.

A label counts for good: the same words on the same site always get it.

## Part 6 of rubric 2

Ten steps, one point each, times the share of the site agents of a build, repeats included, that did the step without trouble (`PROTOCOL.md`, D554). Both reviewers speak against a step alike, so there is one figure a build and not one a reviewer. Without trouble means both:

- the first command of the step in `commands.log` of the agent's folder ended with 0 (a crawl and a run also with 1);
- no reviewer names, in a note of that agent, an obstacle of weight 3 at that step (`step` in `setup.json`).

| Step (`id`) | Its command in the log |
|---|---|
| crawl (`crawl`) | `crawl` |
| spec pack (`spec-pack`) | `plan --pack` |
| review pack (`review-pack`) | `review` of the crawl, without `--ingest` |
| review attached (`review-attached`) | `review --ingest` of the crawl |
| analysis pack (`analysis-pack`) | `analyze`, without `--ingest` |
| analysis attached (`analysis-attached`) | `analyze --ingest` |
| drafts taken in (`drafts`) | `plan --ingest` |
| journeys run (`journeys`) | `run` |
| review pack of the journeys (`journeys-review-pack`) | `review` of the journeys, without `--ingest` |
| review of the journeys attached (`journeys-review-attached`) | `review --ingest` of the journeys |

- Not counted: a call with `--check` or `--help`, `review --not-run`, `analyze --print`, and every other command (`spec`, `report`, `runs`, `compare`, `history`).
- The run of a review is the one it names: by its folder, its name (`full`, `specrun`) or its id, in the run or in an answer file. A review that names none means the newest run at that time: the journeys once `run` has ended well, else the crawl.
- A repeat starts from a copy of the crawl and the spec pack of its site, so those two steps are read from the log of the site.
- A sitting that was laid out without `review/steps.json` asked its reviewers for no step: it has no figure of rubric 2.

## Setup by real difficulty

Beside the score, from 0.8 on (D638). The lay-out writes `review/blocked.json`, and the reviewers say `blocked`, true or false, for each obstacle in `setup.json`. `score` prints part 6 from the blocking obstacles alone, a total with it, and their names. A sitting laid out without that file has no such figure.

## Usability ideas

A review may hold `ideas`, each with a title, a page, evidence and a suggestion. They are no findings: they find nothing for part 2 and are no AI item of part 3. `layout` puts them into `pool.json` under `idea` with the ids I001 and on, the reviewers label them real, trivial or false, and `score` prints the share that is real for each build that has some. `ideasOf` in `report.ts` is the one place that reads them from a report. The unseen sites do not judge them.

## Small check

Before the full scoring (`PROTOCOL.md`, D554): the nine crawls of the new build without agents, then three sites and two reviewers, with the build before from its frozen answers. It has a private folder of its own, with a `scoring.json` of three sites and `"smallCheck": true`; the steps and commands are the same. Its reviewers do not sit in the full scoring. `score` says that it proves no gain, and `ledger` is refused.

## Prompts

Only the words in angle brackets change. The same text goes to every build.

Start of a site agent (Sonnet, high):

> Read `<repository>/bench/briefs/site-agent.md` and do stage 1.
> site: `<site>` (`<url>`), TOOL = `node <repository>/bench/bench.ts tool <P> <site> <after or after2>`, QA = `<folder of the site and build>`, RUN = `<second crawl>`, PACK = `<run of the spec pack>/plan/pack.md`, SKILL = `<copy of the skill of this build>`.
> In your report, also give the number of subagents you started.

Stage 2, to the same agent:

> Stage 2: do the full review of the spec run, as your brief says (its routes only, visual pass included, invariants judged in the same answer).
> RUN2 = `<run>`
> Your specs were accepted as drafted and run: `<n>` of `<n>` journeys passed`<, and which did not, with the message of the tool>`. Add new friction to QA/friction.md and a "Stage 2" section to QA/agent-report.md. Same rules as in stage 1. Send one final message only when everything is attached: findings by severity, invariants passed, failed and unsure (with why), top friction, ending with END OF REPORT.

Blind reviewer (Opus, medium), one as A and one as B:

> You are blind reviewer `<A or B>`. Read `<P>/review/BRIEF.md` and do it, then `<P>/review/BRIEF-setup.md`. Your letter is `<A or B>`.

After `show`, to the same reviewers:

> Your files are sealed. Read `<P>/shown/BRIEF-shown.md` and do it. Your letter is still `<A or B>`.

For the unseen sites there is only `BRIEF.md`.

## The files

| File | What it does |
|---|---|
| `bench.ts` | the commands |
| `config.ts`, `seal.ts` | `scoring.json`, the folders of runs, the hashes |
| `tool.ts` | runs one command of a build; stops at a refusal and at five browsers |
| `run.ts` | crawls, load rule, packs, accepting drafts, freeze |
| `layout.ts`, `pool.ts`, `hide.ts` | what the reviewers get |
| `shown.ts` | part 4 again, with the summary of the report shown |
| `labels.ts`, `material.ts` | checks of the files of a reviewer, and reading a sealed sitting |
| `loop.ts`, `loop-lost.ts`, `loop-ask.ts`, `loop-print.ts` | the loop: its figures, every lost point, what a reader is asked, the print |
| `verdicts.ts` | the labels of the last scoring by the words of a finding |
| `rubric3.ts` | the parts 2, 3 and 6 of rubric 3 |
| `steps.ts` | part 6 of rubric 2: which line of a log is which step |
| `report.ts`, `score.ts`, `figures.ts`, `numbers.ts`, `print.ts` | the figures |
| `unseen.ts` | the unseen sites |

`test/bench-*.test.ts` tests them on invented sites. The scripts were accepted when they printed every figure of the last scoring of 0.5.0 and of the build before it from their sealed labels (D525).
