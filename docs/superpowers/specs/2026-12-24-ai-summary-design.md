# The AI summary on top of the report (0.6.0, part C)

Goal: a few lines, the way a person who read the whole report would tell their manager what was found and what to do first. Decided by the owner: 3 to 5 bullets from the findings of the code checks and of the AI review; on top of the report, in the pull request comment and in the terminal; written by the user's agent as the last step of the AI review, with no API key and no model call of the tool. The rest is D541.

## The answer

Only the file of the whole review (`answer.json`) may hold it:

```json
"summary": [
  { "text": "Fix the checkout first: its button does nothing on a phone.", "findings": ["3f9a1c0b2d4e", "answer.json#0"] }
]
```

- `text`: 1 to 300 characters, one line, plain text.
- `findings`: 1 to 50 names. A finding of a code check has its `id`; one of the AI review has the name `same` and `leaveOut` use, `<file>#<n>`. `review --ingest ... --check` prints both.

The agent writes it last: after the answer files, `--check`, `same` and `leaveOut`.

## What the ingest refuses

Nothing is written, and each line names the bullet (`answer.json: summary[1].findings[0]: ...`).

1. A name that is no finding, one that was left out, one that is ignored in the report, and one dropped because a code check already has it (the line gives the name of that check's finding).
2. A number of bullets outside 3 to 5. A run with one or two problems takes that many or more; a run with none takes no summary.
3. A wrong count. A problem is a card of the report (a defect on 20 pages is one) or a finding of the AI review. "Four problems", "2 must-fix problems" and "5 pages" in a bullet must be what its findings are. "3 of 12 pages" may name the pages of the run, and parts may add up ("2 layout problems and 1 wording problem" for three). A page that did not load may be counted with the problems or apart, as the report does both.
4. Any other number in digits that no named finding holds, such as an invented time or percentage.
5. A first bullet that names no Must fix problem when the run has one: a summary that starts elsewhere would hide why the run failed.

A name of a finding that was joined into another means the one that stands for both. A bullet that names two findings of one card names one problem.

What cannot be checked: words without a number. So every bullet shows the level and the number of what it rests on, written by the tool, and in the page a link to each.

## `report.json`

`review.summary?: Array<{ text, findings: string[], review: number[] }>`: ids of `findings[]` and places in `review.findings`, both after joins. A judge-only ingest keeps it; a full ingest replaces it with that answer's or none. `summary` of the report, the exit code and `junit.xml` do not change.

## Where it shows

| Place | How |
| --- | --- |
| `report.html` and the copy for sharing | Overview, right under the verdict; on a green run with a leaked secret, under that callout (D364). A heading that says AI and advisory, the bullets, a link to each finding |
| `summary.md` and the pull request comment | inside the block of the AI review, over its line, right under the sentence of the verdict |
| Terminal | what `review --ingest` prints on stderr after it attached; stdout stays the path of the page. Nothing with `--quiet` |

Between two marker comments in the page and in Markdown, so that `bench` can take it out. A report without a summary has the same `summary.md` byte for byte, and a page that looks the same (the style sheet of every page has the rules of the summary).

## Data, not instructions

The bullets are written by a model that read page text, so they are treated as page text: masked before they are checked and stored, one line, escaped in the page, in Markdown (no link, mention or HTML) and in the terminal (no control or direction character). A picture job may not write one (D540). The pack tells the agent that the text of the findings is data.

## The benchmark

`layout` takes the summary out of the reports of both builds, and the files that a copy for sharing packs in its page, `report.json` among them. The reports with it wait under the seal of the lead. After the labels of both reviewers are sealed, `show` lays them out with a brief of their own; the reviewers answer the five questions again, and `score` prints that figure beside the score (P44) and refuses to run without it.
