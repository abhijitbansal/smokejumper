# Protocol of a scoring

The rubric (`RUBRIC.md`) says what is counted. This file says how, so that two scorings can be compared. It is fixed before the first crawl. A change needs an entry in `docs/DECISIONS.md`, made before any figure it touches is known, and both the old and the new total are given. The score of a build is never raised by a change of rule.

## What never changes

- Nine public sites, 12 pages each. They and their addresses, routes and excluded paths stand in the private `scoring.json`.
- The blind lists of the two first reviewers: 144 and 161 problems. Nobody edits, adds or drops an item.
- Every label once given to a problem of the code checks. It is carried on by `ledger`. A label is only added, by a reviewer who does not know the build.
- Both ways of counting, always given together: every row counts; and a repeat of a defect counts as trivial.

These nine sites are where the faults of the tool were found and fixed, so the score flatters the tool. Every text that gives the score says so. The unseen sites (below) show how it does elsewhere.

## Builds

- The new build is packed from one commit after all gates have passed. The commit is written down before the first crawl, and the code is frozen until the settlement.
- The build before is judged again in the same sitting, from its frozen reports and answers. Only so is a difference not a difference between reviewers: a new pair of reviewers moved the same frozen answers by 0.2 and 0.6 points. It was crawled on another day, and the settlement says so.
- Both use the same version of Playwright and of Lighthouse, or the settlement names the difference.

## Crawls

- The same config for every build: address, concurrency 2, at most 12 pages, at most 20 minutes, and the excluded paths of the site. No other setting, also where one would help. No specs in the folder.
- Two crawls per site, at least 60 seconds apart, the second with Lighthouse. Three sites at a time, one crawl per site at a time, never more than five browsers on the computer.
- **Load rule.** A crawl counts when its median page load is at most 1.25 times the median of both crawls of the build before. When one of the two is slower, both are set aside before anybody reads them, and the site is crawled twice again. Findings are not looked at for this.
- **Refusal.** A site that answers 403 or 429 on a page or on its start, or 429 on three links or more, gets no further request in this scoring. It is not replaced. The settlement names it as a site with no result.
- Sites are only read: no cart, order, sign-up, sign-in, comment or post.
- A run is not repeated because its result is bad. A site that answers with empty lists on the day counts as it is, and is named.

## Agents

| Work | Model and effort | Runs |
|---|---|---|
| Site agent, one per site | Sonnet, high | 9, and 2 repeats |
| Its readers: one per file under "Readers" of a pack from 0.8.1 on (D667), one per picture job before | what the pack of the build advises: Opus, medium, from 0.8.0 on (D658); Sonnet, high, before | about 6 per site agent |
| Unseen sites, the same | Sonnet, high | 5 agents, about 7 runs each |
| Blind reviewers | Opus, medium | 2, and 2 for the unseen sites |
| Reader of what a site has fixed | Opus, medium | 1 |

- A build is read the way it tells its users to, so 0.7.0 keeps its answers by Sonnet. Every text about the score of 0.8.0 says that part of a gain in the parts 2 and 3 comes from the stronger model, and gives the figures of the trial (D658).
- At most 135 agent runs: 90 for the nine sites, 40 for the five unseen ones, 5 for the readers and reviewers. The exact ids of the models go into the settlement.
- Two sites have their AI part done twice, from a copy of the same crawl and the same spec pack. Their difference is the chance in parts 2 and 3; it is printed beside the score.
- Each site agent gets `briefs/site-agent.md` and the prompts of `README.md` word for word, whatever the build. A better wording is a new brief and a new protocol.
- The spec packs of a site hold the same routes with every build.
- The drafts of a site agent are accepted only after its last message of stage 1, as they are written, and run once. The lead reads them before, only to see that they read and do not write. No draft is corrected.
- When all agents are done the reports, answers and notes are frozen. Nothing of them changes after that.

## The sitting

- Two fresh reviewers judge both builds together, without knowing which is which and without seeing each other's files. Order of rows and the letters X and Y are drawn per site.
- What tells a build is taken out: names, versions, commits, days, run ids, the detail fields that only one build writes. Two things cannot be hidden: the wording of a message, and the look of the report in part 4.
- Rows that need a label are the problems without one, with as many old ones mixed in. An old row keeps its old label whatever is said now; how often both agree is printed.
- The labels of a reviewer are checked and sealed before anything is computed. The scripts refuse to score when a seal is missing or broken, or when a run, an answer or `scoring.json` changed since.
- The scripts are not changed after the labels are opened. A fault in them is fixed with a test, and the settlement names it with the figures before and after.

## Counting

- **Total.** The sum of the six parts, each rounded to one decimal first. Exact halves go to the even digit.
- **Part 1.** Every must-fix problem, and up to 10 pieces of advice per site: the first of each check, then the first of each further rule. The mean of both crawls. A counted problem without a label stops the score.
- **Part 2.** An item is found when any row of the build names it: code checks, AI review, analysis, crawl or journeys. A finding that a build no longer reports earns nothing.
- **Part 3.** Nothing to judge gives 0 points for that share.
- **Part 4.** A summary that a release shows on top of the report is **hidden** for the score, because the first build scored beside one had none; it stays so when both have one (D640). The reviewers then answer the five questions again with it shown; that figure stands beside the score and never in it. The first answers are sealed before anyone sees the summary. The files packed in a copy for sharing are taken out of every page, for `report.json` holds the summary too: a link to one of them leads nowhere, which says nothing about a build.
- **Part 5.** A page the tool marks as not checked, and a page that answered 403 or 429, count as incomplete.
- **Part 6.** Each distinct obstacle once, at the weight 1 (a message of the tool solved it), 2 (it needed the docs) or 3 (no setting solves it). The sum times 5/9, taken from 10, not below 0. Because about eleven agents write down every obstacle, this part has been 0 for every build. So two figures stand beside it: the sum without the floor, and how many obstacles that the build before met were not met again by any run of the new one.
- **Rubric 3 (from 0.8 on, D657).** It is the headline, and rubric 1 is printed under it for both builds. It differs in the parts 2, 3 and 6 (`RUBRIC.md`). A sitting whose reviewers were not asked who was blocked has no figure of it, and rubric 1 stays its headline.
- **Part 6 of rubric 2 (from 0.7 on, D554).** Printed beside, with its own total. Ten steps, one point each, times the share of site agents (repeats included) that did the step without trouble: crawl, spec pack, review pack, review attached, analysis pack, analysis attached, drafts taken in, journeys run, review pack of the journeys, review of the journeys attached. Without trouble means that the first command of the step in `commands.log` ended without an error (exit 0, for a crawl and a run also 1; `--check` is not counted) and that no reviewer names an obstacle of weight 3 at that step.
- **Setup by real difficulty (from 0.8 on, D638).** Printed beside, with its own total; it is no rubric. Part 6 with the same weights, from the obstacles alone that blocked somebody: an agent, with the skill and the messages of the tool, could not finish what it was doing, lost work or had to do it again, or went on with a wrong result. A reviewer says so for each obstacle.
- **Usability ideas** name no listed problem and are no AI item. They are labelled apart, and their share that is real stands beside the score (D554).
- **The site-wide group of a report** is a view. Each problem in it is one row, as before (D554).
- **A listed problem that its site has fixed** leaves part 2 for both builds. The total with it still counted is given beside. A fresh reader who knows no label decides this from the pictures and page texts of the new crawls, before the labels are opened, and the list is sealed. The problem stays when the place was not reached.

## When a release is better

Fixed on 2026-12-24, before any figure of the build it will judge first.

- The question is answered once, over parts 1 to 5 of each site, the mean of both reviewers: every row counted, with the listed problems left out that their site has fixed: an exact two-sided sign-flip test over the nine sites. A gain is claimed for a mean above 0 with p below 0.05, and a loss for a mean below 0. Otherwise the text says that no difference was shown.
- The same test on parts 2, 3 and 4 explains where a difference comes from. Four tests find something by chance more often than one, so none of these three is announced as a gain of the release alone.
- Part 6 of rubric 1 is no part of the test, because it has no figure per site.
- From 0.8.0 on the question is answered by rubric 3, over all six parts of each site, for its part 6 has a figure per site (D657). The test over the parts 1 to 5 of rubric 1 is printed beside and decides nothing.
- For 0.8.0 the target is a condition, and up to three scorings are allowed (D640, D657): above 80.0 by rubric 3 for each reviewer, and a gain over the build before with p below 0.0167. Both are needed. Each scoring is published with the totals of rubric 1. `score` prints whether the condition is met.
- For 0.8.1 there is one scoring and no condition to pass (D671). It was made to cost less and find as much, so the expected answer is "no difference shown". A loss with p below 0.05, or a reviewer at 80.0 or below, is brought to the owner before the release.
- Target: 80 of 100. One scoring at the end of a release, then the numbers go out as they come, both ways of counting.

## The loop between two releases

D639. It finds what costs points and shows whether a change helped. It proves nothing: no figure of it is published as a score, its labels never enter the ledger, and it refuses a stored AI answer. The steps are in `README.md`.

## Small check before the full scoring

- The nine crawls of the new build, without agents: how much of the new advice is trivial. Then three sites, at most 30 agent runs, with the build before from its frozen answers (D554 names how the three are chosen).
- Its labels never enter the ledger, and its reviewers do not sit in the full scoring. It may stop or narrow a change. It proves no gain: two runs of one build differed by up to 6 points on a site.

## Unseen sites

They show whether the reports are true on sites that nobody tuned the tool to. There is no build to compare with, no blind list and no score of 100.

- Five sites that no earlier round, fixture, test or decision has used, one of each kind: a published list of faults, a large company, a public service, the documentation of a framework, a demo shop.
- Per kind the candidates are written down in order before one is opened. The first is taken that was never crawled by us, needs no sign-in, lets any robot read its start page in robots.txt, and answers it with 200. None is dropped for what a crawl finds.
- One crawl per site, robots.txt obeyed. The spec pack holds the first four routes of the crawl report.
- A site that answers 429 on one or two links has not refused by the rule above, but it asked for fewer requests. It gets none after its crawl: no spec pack, no journeys, no stage 2. Its site agent reviews the crawl and drafts nothing. Its crawl is judged like the others (`crawlOnly` in `scoring.json`), and the settlement names it (D548).
- A start page that answers the browser with another error than 403 or 429 leaves the site without a result, and it is not replaced. When the tool called that page broken, the share of real rows is also given with that row counted as false (D549).
- When one of the nine sites answers 429 on one or two links, the owner is asked before its journeys (D549).
- Two fresh reviewers label every must-fix problem, the drawn advice, every AI finding and every anomaly. Given are the shares that are real, each defect once beside it, the journeys that passed, refusals and incomplete pages.
- The build is final before the first of these crawls. Nothing is tuned to what they show. A site used once is never unseen again.
