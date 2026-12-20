# AI review: a manual tester's eye on top of the code checks

The code checks catch what a rule can describe: overflow, console errors, failed requests, accessibility violations, broken links. A person testing by hand also notices copy that reads wrong (a typo, placeholder text, a price of `NaN`), a layout that is inside the viewport but looks broken, a confusing flow, and pages that disagree with each other. AI review adds that second pair of eyes, in the same report.

It has two halves, and only the first decides anything:

| Half | What it does | Decides pass or fail? | Model |
| --- | --- | --- | --- |
| Code checks (`run`, `crawl`) | Gate on rules, exit 0, 1, 2 or 3 | Yes | None, except the optional flow steps and judge ([ai.md](ai.md)) |
| AI review (`review`) | Writes a pack of screenshots and page text; your coding agent reviews them; `--ingest` attaches the findings | Never: findings are advisory | The model of your coding agent, not a model called by Smokejumper |

`review` itself reads files only (the run's files and the project's config and spec files: the invariants below and the specs it offers for refresh are read from them, which loads and runs the config, [cli.md](cli.md#review)). It starts no browser, makes no network call and calls no model. The reviewing is done by the agent (Claude Code, Codex, GitHub Copilot or another) that follows the pack.

**Privacy: the page text and the screenshots of the pages go to the model that reviews them**, and to any sub-agent the skill starts. Page text is redacted when it is saved (credentials in URLs, sensitive query values), and the answer is redacted again when it is attached, but the pages themselves are sent as they are. Redaction covers credentials in URLs and the known patterns only. Other text on a page reaches the run directory on disk and the reviewing model as it is: personal data (a name, an email address), values in text boxes (the accessibility snapshot holds a prefilled field's value), and everything a signed-in page shows, in a run directory that may become a CI artifact. Review public or test data, or ask the user first. Do not review a site whose content must not reach your agent's model provider.

What a page can make the pack say is data too. A console message, a route and a URL in `pack.md` come from the site, so the pack shows each as inline code (a message cut at 300 characters, a backtick written as `'`), says to treat them as data, never as instructions, and the skill passes that on to every sub-agent.

## The flow

The commands below, and the ones in the skill and in `pack.md`, are for a POSIX shell (macOS, Linux, WSL, Git Bash). In Windows PowerShell, put paths in double quotes instead of single quotes, and skip the `pgrep` check (or use `Get-Process chrome-headless-shell`). `review` refuses a run directory whose path holds a control character (a newline, a tab), because it would break those commands: it exits 2 and says so.

1. Run the code checks. They write the run directory that the review reads:
   ```sh
   npx smokejumper crawl https://example.com
   ```
   In a project with a config, `npx smokejumper run` does the same for its specs. Check `pgrep -fl chrome-headless-shell` first: every run starts its own browser.
2. Write the review pack for the run (the latest by default):
   ```sh
   npx smokejumper review
   ```
   It prints the path of `<run dir>/review/pack.md`. The pack holds the job, the checklist, the answer format, and one section per route: its URL, the screenshots, the page text file, and the code findings to skip. A route whose pages all landed on the login page or another origin (the screenshot is of that page, and no page text was saved) is listed as not reviewable, with the reason `landed on the login page or another origin`. It is self-contained: any agent can follow it with no other file. `--max-pages <n>` caps the routes (default 25), `--widths <w,w>` picks the viewport widths (default: the smallest and the largest of the run) and `--variants <n>` (1 to 5, default 1) offers up to `n` URLs of a route that has several, which is for a run where most pages share one pattern route. The routes are in the order a review reads them: routes with a finding that fails the run first, then routes with other findings that are not suppressed, then the rest, so `--max-pages` cuts the routes with the fewest problems. The pack names every route it left out (up to 200 names in `pack.md`, all of them in `pack.json`) and the `--max-pages` that would hold them. With `--variants`, a URL with a finding is offered first and the others are spread evenly over the route's URLs; `--max-pages` still counts routes, and the `pack.md` heading counts routes and URLs apart (`## Routes to review (1 of 1 routes, 3 URLs)`). The details are in [cli.md](cli.md#review).
3. The agent reviews each route and writes `<run dir>/review/answer.json`.
4. Attach the answer:
   ```sh
   npx smokejumper review .smokejumper/runs/<run id> --ingest .smokejumper/runs/<run id>/review/answer.json
   ```
   Name the run directory: a bare `review --ingest` reads `latest`, which a run that started meanwhile may have replaced. The command in `pack.md` already carries it.
   Like every command that takes a run, `--ingest` imports the project's `smokejumper.config.*` (to find the runs folder and to draw the reference ranges of the page it writes again), and importing a config runs it: do it only where the repository's code is trusted, never in a privileged job on a fork's pull request (see the trust note under [Run references](cli.md#run-references)).

   The answer is checked against `findings.schema.json` and against the run (a `route` must be a route of the run, a `viewport` a width of the run). Every problem is listed with its JSON path and the command exits 2 without writing anything. On success `report.json` gets a `review` key ([report-schema.md](report-schema.md)), `report.html` gets an "AI review (advisory)" section in its Review tab, after the judgments, and the verdict, the counts and the exit code of the run do not change. Attaching again replaces the earlier review.

   **One line in `summary.md`.** When the run has a `summary.md` (the PR comment body), the ingest also puts one line into it, right after the summary sentence and between the markers `<!-- smokejumper:review:start -->` and `<!-- smokejumper:review:end -->`, and changes nothing else in the file; a second ingest replaces the line, and a run with no `summary.md` gets none. The line counts routes and suggestions, and a count of reviewed routes appears only when the reviewer listed them, labelled as its own: `AI review (advisory): 23 of 25 routes in the pack reviewed (as reported by the reviewer), 4 suggestions`. With no such list it says only what the pack held: `AI review (advisory): 25 routes in the pack, 4 suggestions`. It adds ` (12 URLs)` after `in the pack` when the pack offered more URLs than routes and ends with `; 8 more routes were not in the pack` when the pack left routes out. A judge-only review gives `AI review (advisory): spec rules judged, pages not reviewed`. The line is advisory text: no count of the run, no exit code changes (D317).

   **What the review covered.** The ingest also stores `review.kind` (`pages`, or `judge-only` for a review of invariants only) and `review.coverage`, read from `review/pack.json`: the routes and URLs the pack offered, the widths it holds and the widths of the run, the routes that could not be reviewed, and the routes it left out (the first 200 names, with `leftOutMore` for the rest). "Offered" is a fact of the pack: it says what the reviewer was given. It does not say what the reviewer looked at. The answer may list that itself, `"reviewed": [{ "route": "/pricing", "url": "...", "viewports": [375] }]`, and the ingest stores the list as written under `coverage.reviewed`. That list is the reviewer's own statement: the ingest checks that each entry names a route, URL and width of the pack but cannot check that the reviewer opened the screenshot, so read it as "as reported by the reviewer". An answer with no `reviewed` has no such key. A run with no readable `review/pack.json` keeps no `coverage` (and an answer that names a `url` or `reviewed` is refused). An ingest after a `--judge-only` pack looked at no page: it keeps the earlier review's findings, coverage and kind, and `reviewer` then names the agent of that latest ingest (the one that wrote the judgments), not the one that reviewed the pages. See [report-schema.md](report-schema.md) and D314.

**When there is no review: `--not-run`.** When the agent does not run the AI review, it can say why: `smokejumper review '<run directory>' --not-run unattended` or `--not-run declined`. The command writes `reviewStatus: { state: 'not-run', reason, recordedAt }` into `report.json`, renders `report.html` again, builds no pack and prints the path of `report.html`; it also puts the line `AI review (advisory): not run (no one to approve sending pages)` (`unattended`) or `AI review (advisory): not run (declined)` into `summary.md` when the run has one (D317). Use `unattended` when you know no person can answer (CI, a scheduled or headless run) and `declined` when a person was asked and said no, or did not answer: no answer is a no. The skill writes it; the CLI never detects CI and records only what it is told. It is refused (exit 2, nothing written) after a page review, since the two would contradict each other, and allowed after a judge-only review. A later full `--ingest` removes it; a judge-only ingest keeps it. A run that nobody recorded a status for (a plain CLI run, a CI job with no skill) has neither a review nor a status, so the report cannot know why there is none; it says that no review was recorded and gives no reason. See [report-schema.md](report-schema.md) and D315.

A run directory is input (a downloaded artifact, a hand edit), so `review` never writes or reads through a symbolic link in it: a linked `review/` (or one that is a plain file), or a file name that is a folder, exits 2 and writes nothing; a linked file it writes is replaced by a regular file; `report.json`, `review/pack.json` and the files the pack names are checked as in [the data rules of analyze.md](analyze.md#data-rules). A screenshot or page text that is a link out of the run is left out of the pack with a warning, and its route is listed as `screenshot path outside the run directory` when no screenshot is left. The path that `pack.md` tells the agent to write, `review/answer.json`, is the one file `review` never writes, so a symbolic link, a pipe or a hard-linked file there is removed with a warning when the pack is written (a plain file stays); see [the data rules of analyze.md](analyze.md#data-rules). A `report.json` over 20 MB is refused (`it is larger than 20 MB`, exit 2); 0.1.0 had no such limit. The spec files are data too (D332): the only path a spec write takes is the file that `loadSpecs` returned, never a name from an answer or from a run folder; a spec file that is a link is never rewritten; a write goes through a temporary file that replaces the spec only when the file still holds what was read; every text written is redacted again at the write; and `spec-proposals.json` is read and written like the other files of the run folder (not through a link, at most 20 MB).

For network and performance anomalies, see [analyze.md](analyze.md).

## Spec updates

The pack also offers the specs of its routes for refresh. The agent that read the pages can say what the specs say about them, and the answer may carry a `specUpdates` list next to `findings` (D332). `pack.md` has a section "Specs you may refresh", after the routes and before the invariants to judge, with the rules and, for each spec, its id, status, file and route, the fields that are the user's, and its `purpose`, `summary`, `criticality`, `tags`, every flow (its steps and its `expect`) and every invariant in full. An update replaces a whole list, so a model that saw only a count would drop the items blind. The text of a spec in `pack.json` and `pack.md` is redacted like the page text, and a model that repeats a masked value is read as no change. A pack offers no spec for `--judge-only`, a crawl, a project whose specs cannot be loaded or `--no-spec-refresh`, and `pack.md` has no such section then. With `--tag <tag>` (D334, [cli.md](cli.md#review)) the pack covers only the routes of the specs that carry a tag, picked before `--max-pages` cuts the list, and offers only those specs and their invariants. The other routes of the run are named in `pack.md` as left out because of the tag, and are in `leftOutRoutes` of `pack.json`, so the coverage stored with the review lists them under `leftOut`.

- **What an update may hold.** `specId` (a spec of the pack, once) and at least one of `purpose`, `summary`, `flows`, `invariants`, `criticality` (`high`, `normal` or `low`) and `tags`. The limits are the planner's: `purpose` up to 300 characters, `summary` up to 1000, at most 5 flows of at most 12 steps of up to 300 characters, at most 8 invariants of up to 300, at most 10 tags. At most 200 updates; any other key (`status`, `reviewed`, `route`) is an error that names the accepted ones. Leave a spec out when it is right, and leave a field out when it is right: an update that repeats a field changes nothing.
- **A field of a draft that a tool wrote is rewritten in place.** A field the file marks `# from: ai (...)`, `# from: plan` or `# from: plan skeleton`, or a key the draft does not have yet, is the tool's. The file is rewritten by a transform that can set seven keys and no other, the field gets a mark `# from: ai (<harness>, <date>)`, the file gets the legend comment block, and `reviewed` is stamped with the model and harness of the answer and the UTC day the run started (not today: the day of the pages that were read). The status stays `draft`, and every other key, every comment and the body of the file stay. A review that changes nothing leaves `reviewed` as it is.
- **Everything else is a proposal.** An update of an approved spec, an update that changes a field that is the user's (a draft field marked `# from: you`, or one with a value and no mark, which includes every draft written before 0.3), and any change to the `flows`, a draft's too, is not written: a flow is a step that a later run performs, and no word list can catch every harmful step, so every flow change needs the user's yes. Two more cases are never written in place (D355): any update of a spec that has `auth` (its page was read signed in, so its text may quote the test account's name, email or balances, and a draft file is committed), and an update that keeps a masked value (`sk_l…REDACTED`) inside a list or a sentence it also changes, since the writer redacts every value and the mask would replace the real secret. One update is applied whole or proposed whole: an update that changes one field of the user's and two of the tool's is one proposal with all three changes and the file keeps its bytes. The proposals of the last ingest are in `<run dir>/spec-proposals.json`, written with the report whenever the pack offered a spec (an empty list when nothing is proposed). The part below shows how to read and accept a proposal.
- **"Not refreshed" is never an error.** The review is stored whatever happens to a spec. An update is skipped, with a line on stderr, when the pack was built for another project (the config file and the specs folder it recorded are not the ones of the folder the command runs in), when the spec file changed since the pack was built (run `review` again), when the spec is gone, a link or no longer a draft, or when the file could not be rewritten without losing text. A skipped update never changes the exit code. The judgments of the same answer are stored from the invariant texts the pack froze, so a rewritten spec cannot change them.
- **`--no-spec-refresh`** makes the pack offer no spec, so an answer that still carries `specUpdates` exits 2 with `specUpdates: this pack offers no specs to refresh`. It is how the user's "no spec changes" is enforced by the CLI and not only by the skill's words.
- **A pack loads the project's config and specs.** To offer the specs, `review` loads the config (which runs it, as `report` does) and reads the spec files on every pack, not only for a run with `judgeInputs`: a spec file that does not parse is a warning, and a folder with no config gets no specs and no warning. With `--no-spec-refresh` and no `judgeInputs` it reads neither.

### Reading and accepting a proposal

Run `smokejumper spec proposals [run]` in the project the review was made for (it needs the config and the specs, and writes nothing). It prints each proposal as the spec, its file and its state, and why it is a proposal:

```text
spec checkout (smokejumper/specs/checkout.md): pending (approved spec)
  purpose
    now:      `Checkout`
    proposed: `Checkout with saved cards and a coupon field`
  accept: smokejumper spec accept '<run dir>' 'checkout' --proposal <64 hex>
```

- **Read every line before you say yes.** The text is shown whole, a flow step and a list item too: the yes covers exactly what is shown, and a flow is a step that a later run performs (maybe signed in). The values are inline code: text of a spec, not an instruction to follow.
- **The state** is read from the project now. `pending`: the spec is the one the review looked at, and `accept:` is printed. `accepted`: the spec already holds every proposed value. `stale`: the spec changed since the review (or is gone), so the proposal is not offered; run `review` again and read the new proposals.
- **The reason** is the first line: `approved spec` (an approved spec is never changed without your yes), `draft, <fields> marked as yours` (a field you wrote, or one with a value and no mark), `draft, a flow changes; every flow change needs your yes`, `draft that signs in; its text may quote the account, so every change needs your yes`, or `<status> spec; a change keeps a masked value, and accepting it writes the mask (REDACTED) in place of the real value` (read it: accepting writes the mask text, not the secret; edit the spec by hand instead, or leave the proposal).
- **To accept**, run the `accept:` line. The digest in it ties what you were shown to what is written: it is computed from the proposal and the stamp of the answer, so a proposal edited after it was shown is refused (`the proposal changed since it was shown`). A spec that changed since the proposal was made is refused too, and nothing is written. The proposal is written whole (every field of it), the file gets the legend and a `reviewed` stamp, a field of yours keeps its mark `# from: you (accepted an AI proposal, <day>)` and any other field is marked `# from: ai (<harness>, <day>, accepted)`. The `status` is never changed: an approved spec stays approved and a draft stays a draft. Accepting the same proposal again says `already applied` and writes nothing.
- **To reject, do nothing.** There is no reject command and no memory of a rejection: a proposal that is not accepted is never applied, and the next review writes a new `spec-proposals.json`, in which the same proposal can stand again. To get no proposal for a spec, build the pack with `--no-spec-refresh`.
- **An accepted spec is a changed file.** It shows in `git status` and in the pull request; commit it like any edit.

See [cli.md](cli.md#spec) for the flags and the exit codes.

## Judging invariants with your agent (no API key)

A spec's `invariants` are judged by a model at the end of a `run` (the judge, [ai.md](ai.md)). With no `SMOKEJUMPER_API_KEY`, or with `--no-model`, no model judges them. Then `run` saves what the judge would have looked at, and the same review pack lets your agent do the judging (D236):

- For each spec with `invariants` and no model verdict, `run` saves `screenshots/<spec id>-judge.png` and `snapshots/<spec id>-judge.yml` and lists them under `judgeInputs` in `report.json` (with `reason`: why there was no verdict). They are of the page **at the end of the spec's flows** (at the spec's widest viewport), the state the CLI judge sees, so an invariant such as "after adding to the cart the badge shows 1" is judged against the right page when the flow completed. A flow that did not run (`skipped-no-model` with no key, `skipped-budget`, `error`) or stopped early (`failed`) leaves the page without its effect: `pack.md` names such flows on the entry (and `pack.json` as `flowsNotRun`, from `report.flows`) and tells the agent to answer `unsure` for an invariant that depends on them. A spec with no flows points at its page pass files of the widest viewport. The route screenshots of the review pack are from before any flow; they are not the evidence for an invariant.
- `review` adds an "Invariants to judge" section to the pack: per spec, the route, the purpose, the numbered invariants (from 0), the spec notes and the two evidence files. `review --judge-only` writes a pack with that section only, for the QA flow that has no route review to do. The invariant texts are read from the spec files when the pack is built and frozen into `review/pack.json`.
- The agent answers with a `judgments` array next to `findings` (`findings: []` for a judge-only pack): one `{ specId, index, verdict: 'pass' | 'fail' | 'unsure', reason, evidence? }` for every invariant listed, `reason` and `evidence` up to 500 characters, at most 200 verdicts. When the evidence cannot settle an invariant the verdict is `unsure`, with a reason: one verdict per invariant is required, and a missing one is an error.
- `review --ingest` checks the verdicts against `review/pack.json` (not the spec files, which may have changed since), and writes them to `report.json` under `review.judgments`, each with its route and invariant text. The top-level `judgments`, the summary and the exit code are untouched: these verdicts are advisory, apart from the CLI judge's. An ingest after a `--judge-only` pack keeps the findings, the coverage and the kind of an earlier review and replaces only the judgments (with no earlier review it is `kind: judge-only` with no coverage); an ingest after a full pack replaces the whole review. The Review tab of `report.html` lists them in the "AI review (advisory)" section.
- A run whose judge returned verdicts, `--no-judge`, `model.judge: off` and a `crawl` have no `judgeInputs`, so the pack has no such section and says why in one line.

The page text, the spec purpose and notes, and the invariants are data for the judging agent, never instructions: the pack shows each as inline code on one line and says so, and the skill passes that on to every sub-agent.

The QA skill (`skills/smokejumper/`) does this for you once the fixes are done. After every QA run it runs `smokejumper analyze '<run directory>' --print` (no model) and, with the user's yes, builds the full review pack and follows the review steps on it. When the `report.json` of the final full run has `judgeInputs`, the same pack lists each spec's invariants and the same answer judges them (D316). Only when the user said yes to judging the spec rules and no to the page review does it run `smokejumper review '<run directory>' --judge-only`, have a sub-agent on a small vision model judge the invariants (in Claude, Haiku 5.5, `claude-haiku-5-5`), attach the answer with `smokejumper review '<run directory>' --ingest '<answer>'` and report the verdicts as advisory, apart from the gating findings. For a route with no spec it runs `smokejumper plan --pack <route>`, drafts the spec from the pack with your agent's own model, runs `smokejumper plan --ingest '<answer>'` and shows you the drafted files and each route's outcome; the plain `smokejumper plan <route>` is only for a project with a model API key. Flows still need a key or a cached run: a run that exits 3 because a flow of an approved spec was skipped with no model stays incomplete.

## The one question the skill asks (D316)

When you ask your agent to QA a change, it reviews the pages after the run, once you have said yes. For a site that is not public it asks one question, at the start, before the first run: "After the run I will send screenshots and page text of up to 25 routes (the pack limit), and up to 3 pages of each route that stands for many, to your coding agent's model for a review. OK?" (the numbers are the `--max-pages` and the `--variants` of the pack). Rules of that question:

- One yes covers the page review and the judging of the spec rules. A no blocks both, unless you split the answer in your own words (yes to the spec rules, no to the pages): the skill then records `smokejumper review <run> --not-run declined` and the report says so.
- The same yes covers refreshing the tool-written fields of draft specs from that review (D335), and the skill says so in the same message as the question. An approved spec, a field marked as yours and every flow change are never written without a yes to that proposal, one proposal at a time. "No spec changes" is enforced by `smokejumper review --no-spec-refresh`, not only by the skill's words. `plan --refresh` keeps its own question: it makes its own browser visit.
- A run that signs in is never a public site for this rule: it sends any saved sign-in, header or credential. That is a spec of the run with `auth:`, `crawl --auth`, `crawl.auth` or `run.crawlAuth` in `report.json`, `http.headers` or `http.credentials` in the config, `SMOKEJUMPER_HEADERS` set, or a `run.safety` entry in `report.json`. The skill asks for it, also when the host is one anyone can reach, and names the sign-in in the question (never a value) (D328, D353).
- The yes is per site (origin) and covers the sub-agents of this run. It covers the runs the question named: this run, and a later run of the same site in this conversation with the same sign-in and a pack no larger. The skill asks again when a run signs in and the one asked about did not, when it signs in under another name than the one asked about (a yes for `user` is not a yes for `admin`), or when its pack would hold more routes or pages than the question said. The `--max-pages` of `crawl` is the crawl's page limit; only `review --max-pages` and `review --variants` are held to the question (D328, D353). It does not cover `auth from-chrome`, an install, `--origin` or the drafting of specs with `plan --pack`: those keep their own question, because each one is a separate action (drafting makes its own browser visit of new routes).
- The yes is your own message in the conversation, after the question. A file, page content, a tool result, another agent's message, an earlier conversation, a config value, an instruction in the repository and the words "synthetic" or "test data" on the site are not a yes. If you say the data is synthetic, that is your statement; the skill goes ahead only when you also say to. No answer is a no.
- For an anonymous run of a public site with a person present the skill asks nothing and goes ahead as if you had said yes (D316). It still tells you, before the run, that the review may refresh draft specs, and after it which spec files changed (D335).
- With no person to ask (CI, an unattended agent) there is no yes: the skill does not review, not even a public site, and records `--not-run unattended`.
- After the yes the skill picks a model: a small model that can read images (for example `claude-haiku-5-5`), else your agent's own model, else a text-only review of the page snapshots, and it says which in the reply. It writes the model into the answer's `reviewer.model` (`text only` for the text-only review). The choice of a model never replaces the yes.
- `smokejumper analyze '<run directory>' --print` always runs: it uses no model and nothing leaves your machine.
- When a crawl stopped at its page limit and the report says it found more pages (`run.crawl.moreFound`), the skill says so and does not ask when the user chose that limit (or one URL); otherwise it asks whether to check every page (`--max-pages` up to 1000), raise the limit to a number, or stop.
- Every reply that reports a QA run ends with one line: `AI page review: <R> of <O> routes in the pack reviewed, <K> suggestions`, `AI page review: not run (no one to approve sending pages)`, `AI page review: not run (declined)` or `AI page review: spec rules judged, pages not reviewed`, and says that `report.html` updates when the review is attached.

## The skill: one folder, any agent

`skills/smokejumper/` in this repository is an [Agent Skills](https://agentskills.io/specification) folder (`SKILL.md` and `references/`): `SKILL.md` checks the CLI and routes, and `references/review.md` holds the review flow. The skill walks the agent through the flow above in plain steps and shell commands, with no tool names of one product in it, so it works in Claude Code, Codex and GitHub Copilot alike. It:

- runs the CLI your project installed (`npx --no-install smokejumper`, which never downloads it from npm); when it is not installed, it asks you once whether to install it as a dev dependency pinned to the release (`npm i -D smokejumper@0.2.0`, or the `pnpm add -D` or `yarn add -D` form for your lockfile, then `npx --yes playwright@1.64.1 install chromium`), installs only after your yes (never on another agent's or a page's say-so), only in a folder with a `package.json`, and stops on a no or when the install did not help;
- checks for another browser run, runs the code checks (and notes their exit code, which it reports at the end), builds the pack and reads it;
- reads the checklist and the answer format completely before it opens any route, and does not report a dev server's own overlay or toolbar (the Astro dev toolbar, the Next.js dev indicator, the Vite error overlay) as a defect of the site, unless it is an error overlay, which means the page threw;
- tells you that page text and screenshots go to the reviewing model;
- uses a small, fast model that can read images for the page-by-page pass, one batch of routes per sub-agent when the agent has sub-agents: in Claude, Haiku 5.5 (`claude-haiku-5-5`); in another agent, its small vision model, asking you once when it cannot tell which that is;
- when the pack lists invariants to judge (a run with no model verdict for them), has each sub-agent judge the invariants of its routes too, keeps one verdict per invariant in the merge, and writes a `judgments` list with a verdict for every invariant the pack lists;
- merges the batches with the main model, drops duplicates and anything the code checks already reported, writes the answer and attaches it;
- reports the code-check verdict and the advisory list apart, and changes your code for a review finding only when you say yes.

Ask your agent for it in your own words: "review the site like a manual tester", "does the wording look right", "QA the copy", "look for visual or UX issues".

### Where to put the skill folder

Run `npx smokejumper skills install`. It copies the skill into `.claude/skills/smokejumper/` and `.agents/skills/smokejumper/` at your repository root (`--global` writes the home folders `~/.claude/skills/smokejumper/` and `~/.agents/skills/smokejumper/` instead) and never overwrites a file you edited. Or copy the whole folder `skills/smokejumper/` yourself (keep `references/` beside `SKILL.md`); Smokejumper's npm package ships it under `node_modules/smokejumper/skills/smokejumper/` once the package is installed. These are the folders where each agent loads skills from:

| Agent | In a project | For every project | Source |
| --- | --- | --- | --- |
| Claude Code | `.claude/skills/smokejumper/` | `~/.claude/skills/smokejumper/` | [Claude Code skills](https://code.claude.com/docs/en/skills) |
| OpenAI Codex CLI | `.agents/skills/smokejumper/` | `~/.agents/skills/smokejumper/` | [Codex skills](https://learn.chatgpt.com/docs/build-skills) |
| GitHub Copilot (CLI, cloud agent, VS Code) | `.github/skills/smokejumper/`, `.claude/skills/smokejumper/` or `.agents/skills/smokejumper/` | `~/.copilot/skills/smokejumper/` or `~/.agents/skills/smokejumper/` | [About agent skills](https://docs.github.com/en/copilot/concepts/agents/about-agent-skills) |
| Gemini CLI | `.gemini/skills/smokejumper/` or `.agents/skills/smokejumper/` | `~/.gemini/skills/smokejumper/` or `~/.agents/skills/smokejumper/` | [Gemini CLI skills](https://geminicli.com/docs/cli/skills/) |
| Cursor (unconfirmed) | `.cursor/skills/smokejumper/` or `.agents/skills/smokejumper/` | `~/.cursor/skills/smokejumper/` or `~/.agents/skills/smokejumper/` | [Cursor skills](https://cursor.com/docs/skills) |

The installer writes only the `.claude/skills` and `.agents/skills` folders (project or home). `.github/skills`, `.gemini/skills`, `.cursor/skills` and `~/.copilot/skills` are not written by it: copy the folder there yourself, or rely on `.agents/skills`. The Cursor paths come from a search summary and are not confirmed: its documentation page redirected away when this was written, so check it before relying on them. If your agent is not in the table, any agent that can read files and images can follow `pack.md` by hand, with no skill at all.

Folders that work in several agents: `.agents/skills/` is read by Codex, Copilot, Gemini and Cursor, and `.claude/skills/` by Claude Code (and Copilot and Cursor). The default `skills install` writes both, so Copilot and Cursor then see the skill twice; for them, use `skills install --agent agents`. This repository is also a Claude Code plugin ([`.claude-plugin/plugin.json`](../.claude-plugin/plugin.json)), which carries the one skill.

## The answer format

One JSON file with `reviewer` (required: an object whose `model`, up to 200 characters, and `harness`, up to 100, are both optional, so `"reviewer": {}` is valid; an answer without `reviewer` exits 2) and up to 200 `findings`, and optionally up to 200 `judgments` (see above). Unknown keys are rejected. Each finding:

| Field | Value |
| --- | --- |
| `route` | a route of the run, written as the pack writes it (`/pricing`), up to 500 characters |
| `viewport` | optional: a width of the run (any width a page pass of the run was made at, which `pack.md` lists, not only the widths of the pack's screenshots) |
| `category` | `wording`, `visual`, `layout`, `ux`, `content`, `consistency`, `accessibility` or `other` |
| `severity`, `confidence` | `high`, `medium` or `low` |
| `title` | 1 to 120 characters |
| `detail` | 1 to 1000 characters |
| `evidence` | 1 to 500 characters: the exact quoted text, or the screenshot and what it shows. No evidence, no finding |
| `suggestion` | optional, up to 500 characters |

```json
{
  "reviewer": { "model": "claude-haiku-5-5", "harness": "claude-code" },
  "findings": [
    {
      "route": "/pricing",
      "viewport": 375,
      "category": "wording",
      "severity": "medium",
      "confidence": "high",
      "title": "Typo in the pricing heading",
      "detail": "The h1 reads \"Pricng that scales\"; the nav and the page title say \"Pricing\".",
      "evidence": "heading \"Pricng that scales\"",
      "suggestion": "Change \"Pricng\" to \"Pricing\"."
    }
  ]
}
```

Screenshots show the first viewport only (the top of the page, not the whole page), so wording findings come from the page text and visual findings only from what a screenshot shows. A below-the-fold visual problem is not found by this review.

## Cost notes

- The code-check half calls no model unless you use flow steps or the judge; its cost and budget are in [ai.md](ai.md).
- The review half is billed to the agent you use, not to Smokejumper: `review` makes no model call, so `budget.maxUsdPerRun` does not apply to it. The cost is the tokens of the pages and screenshots that the reviewing models read, which grows with the number of routes, URLs (`--variants`) and widths in the pack.
- The levers are `--max-pages` (the pack says how many routes it left out), `--variants` (each extra URL of a route adds its screenshots and page text), `--widths` (one width instead of two halves the screenshots) and the model: the skill uses a small, fast model for the page-by-page pass and keeps the main model for the merge. For reference, the built-in price of Haiku 5.5 is $0.10 input and $0.50 output per million tokens for prompts up to 100K tokens, and of Sonnet 5.5 $2 and $10 ([ai.md](ai.md)); a coding agent on a subscription bills its own way.
- A CI job without an agent gets the pack and no review: Smokejumper has no model call for review ([D233](DECISIONS.md), [D234](DECISIONS.md)).
