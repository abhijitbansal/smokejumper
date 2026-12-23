---
'smokejumper': minor
---

The report page tells you more without a second look.

- A card in "Fix these first" names the element and the amount, such as `button.next, 7 px past the edge at 375 px` or `404 /about`, and an accessibility card names its rule in plain words.
- Findings that read the same are one card with every route on it, so the list no longer repeats itself. The number beside the heading counts cards.
- When an AI reviewed the pages, the Overview shows its three strongest suggestions under the fix list, marked as advisory.
- A run that passes only because its specs are drafts says what would fail an approved spec. Spec rules a model judged as failed are counted beside the verdict. Neither changes pass or fail.

For readers of `report.json`: `summary.draftFailures` is new and optional.
