---
'smokejumper': minor
---

The report page tells you more without a second look.

- A card in "Fix these first" names the element and the amount, such as `button.next, 7 px past the edge at 375 px` or `404 GET /about`, and an accessibility card names its rule in plain words.
- Findings that read the same are one card with every route on it, so the list no longer repeats itself. The number beside the heading, "Show N more" and the two tables by kind and by route now count problems, as the verdict and the tabs do; a card that stands for more than one says so and links to each. A request that failed for two HTTP methods stays two cards.
- "Also on N other pages" counts pages, not elements. More elements on the page you are reading are said apart.
- Layout tips have a title of their own, `Something covers this content` and `Content runs into the next block`, and say what is covered or how far it spills.
- A page slow on its first load only shows both times, and the Performance tab no longer says that nothing went over the fail limit.
- The contrast finding is titled `Text is hard to read against its background`. Characters that reorder a line are shown as codes.
- When an AI reviewed the pages, the Overview shows its three strongest suggestions under the fix list, marked as advisory. Each finding can say what the visitor loses. The low ones are folded under `Small things` at the end of the Review tab.
- On a phone the Review tab shows each suggestion and verdict as a block of its own, so nothing runs off the edge and titles are no longer cut.
- A run that passes only because its specs are drafts says what would fail an approved spec. Spec rules a model judged as failed are counted beside the verdict. Neither changes pass or fail.

For readers of `report.json`: `summary.draftFailures` is new and optional.
