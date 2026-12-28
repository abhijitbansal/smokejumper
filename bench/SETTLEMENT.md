# Settlement of <version> (<day>)

Copy this page into the private folder of the scoring and fill it in there. What goes public follows D450 and D522.

## What was judged

- New build: <version>, commit <40 characters>, packed as <file>, sha256 <hash>.
- Build before: <version>, commit <40 characters>, from its frozen answers. Crawled on <days>, the new one on <days>.
- Rubric 1 is the headline; rubric 2 stands beside it (D554). `bench/` at commit <40 characters>. Playwright <version>, Lighthouse <version>.
- Models, exact ids: site agents <id>, picture readers <id>, reviewers <id>, reader of fixed problems <id>. Agent runs: <n> of at most 135.
- Sites with a result: <n> of 9. Refused: <site or none>. Set aside by the load rule: <crawls or none>.
- Small check before this scoring: <what it found, as what it is, or none>. It proved no gain.

## Score

<the table that `score` prints, both ways of counting, both reviewers>

- With the problems that their sites have fixed still counted: <totals>. <n> problems are gone.
- Part 4 with the summary shown: <points>, total <total>. Not in the score.
- Part 6 without the floor: <points>. Obstacles of the build before that were not met again: <n of n>.

## Rubric 2, beside the score

Part 6 is the only difference. Never give its total without that of rubric 1.

<the table of part 6 and the totals of rubric 2, and the table of the ten steps, as `score` prints them>

- Steps an agent did with trouble, and why (a command that failed, or an obstacle of weight 3): <list from `lead/figures.json`, `steps`, or none>.
- Usability ideas that are real: <the line that `score` prints, or none reported>. Beside the score, in no part of it.

## Is it better

<the line `parts 1 to 5` that `score` prints>. Claimed: <a gain | a loss | no difference shown>.
Parts 2, 3 and 4 beside it: <lines>. Two runs of one build differ by up to <points> in part 2 and <points> in part 3.

## Must fix and journeys

- Must fix of the new build: <n> problems, <n> real, <n> trivial, <n> false, per reviewer.
- Journeys: <n> of <n> passed on the first run.

## Unseen sites

<the table that `unseen-score` prints>. Journeys: <n> of <n>. Refused: <site or none>.

## Limits

- The nine sites are the ones the tool was tuned on, so the score flatters it.
- The reviewers are Claude models, and so are the site agents.
- The two builds were crawled on different days.
- Differences from `PROTOCOL.md`, every one, with the reason: <list or none>.
- What a reviewer or an agent told about its own work: <list or none>.
