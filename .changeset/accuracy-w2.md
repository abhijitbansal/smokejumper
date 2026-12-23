---
'smokejumper': minor
---

Crawls and flows on real sites:

- A flow click that opens a new tab is followed: the next steps run in that tab, under the same guards. A step that opens a tab on another site fails, whichever of its tabs that is.
- A step is matched against the names of controls first, whole before partial, and only then against plain text, so `Click "Save"` presses the Save button, not a heading that says Save. A skipped step says why (how many controls answer to the name, or none).
- A crawl no longer visits links that act on a plain visit (`add-to-cart`, `delete`, `action=delete` and the like, also written `action[]=delete`); `crawl.excludeQuery` sets the list, as `name` or `name=value`.
- A crawl of a site that is not your base URL obeys its `robots.txt`; `--ignore-robots` or `crawl.robots` changes that. The terminal says how many pages it left out, and what to do when only the start page is left. A very large or crafted `robots.txt` cannot slow or fill the run. `/about` and `/about/` are checked once when they answer with the same page, and both when they differ.
- Query values such as `author=` and `keyword=` are no longer hidden in reports; secrets still are, and `pass=`, `pin=`, `sid=`, `csrf=`, `ticket=` and the like are now hidden too.

Reports and drafts:

- The summary counts user journeys by how they ended (`8 user journeys (6 passed, 2 failed)`).
- In `summary.md`, the Flows line counts a healed flow as passed, as the first line does: `6 passed (1 healed), 0 failed, 0 skipped`.
- A failed flow of a draft spec shows as skipped, with why, in the JUnit report, not as passed.
- After `review --ingest`, the judgment counts include your agent's verdicts.
- A second `plan --ingest` corrects a draft that nobody has changed, instead of skipping it.
