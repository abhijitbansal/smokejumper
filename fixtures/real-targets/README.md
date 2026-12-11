# Real-target labels

The weekly workflow `.github/workflows/real-targets.yml` crawls real sites with `eval --url` and scores what it finds against the labels here. Nothing in this folder is a test fixture served to the tool: a real site has no planted truth, so a person says which findings are real.

There is one file per target, `<site>.labels.json`:

- `foundry.labels.json`: the owner's Astro site, built and served by `astro preview` inside the job (the repository is private; the job skips when the `FOUNDRY_REPO_TOKEN` secret is not set).
- `books-toscrape.labels.json`: `https://books.toscrape.com`, a public practice shop.

Both start as an empty list, so the first run labels nothing and reports every finding as unlabelled.

GitHub runs a scheduled workflow only from the default branch, so the weekly job does not run until this branch is merged to main. GitHub also turns scheduled workflows off after 60 days with no repository activity; if the job stops, re-enable it in the Actions tab.

## What a label is

A label is one entry of a JSON list:

```json
[
  { "fingerprint": "<finding fingerprint>", "label": "real" },
  { "fingerprint": "<finding fingerprint>", "label": "false-positive" }
]
```

- `fingerprint` is the finding's fingerprint, copied from the job summary or from `eval-url.json`. It does not depend on viewport.
- `"real"`: the finding is a true defect on that page.
- `"false-positive"`: the finding is wrong, a check flagged something that is not a defect. Only these count against the target of under 1 false positive per 20 pages checked (`docs/PLAN.md` M7).

Unknown keys, any other label value and one fingerprint labelled both ways are errors (`eval` exits 2 and the workflow fails). A fingerprint listed here that no longer matches any finding is harmless; the job summary lists it under "Labels matching no finding in this run" so a stale label can be removed.

## Labelling a new finding

1. Open the run's job summary. Findings with no label are listed under "N findings to label", with fingerprint, severity, source, route and message. The run also uploads `eval-url.json` as an artifact (`eval-url-<site>`) with every finding in full.
2. Open the page and decide whether the finding is real.
3. Add `{ "fingerprint": "...", "label": "real" }` or `"false-positive"` to `<site>.labels.json` and commit it. The next run counts it.

A rate computed while findings are unlabelled is a lower bound: it counts only the findings someone has called false positives.
