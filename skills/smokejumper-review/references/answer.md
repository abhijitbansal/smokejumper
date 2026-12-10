# The answer file

Write one JSON file: `<run directory>/review/answer.json`. `pack.md` names its exact path, and `findings.schema.json` in the same `review` folder is its JSON Schema. The file is an object with `reviewer` and `findings`. Unknown keys are rejected.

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

## Fields

| Field | Required | Value |
| --- | --- | --- |
| `reviewer` | yes | an object; `{}` is valid, but leave it out and the attach fails |
| `reviewer.model` | no | the model that did the review, such as `claude-haiku-5-5`; up to 200 characters |
| `reviewer.harness` | no | the agent that ran it, such as `claude-code`, `codex` or `copilot`; up to 100 characters |
| `findings` | yes | at most 200 findings; an empty list is a valid answer ("nothing found") |
| `route` | yes | a route of the run, written as the pack writes it (`/pricing`); up to 500 characters |
| `viewport` | no | a width of the run, in pixels; `pack.md` lists the run's widths, not only the ones its screenshots are at |
| `category` | yes | `wording`, `visual`, `layout`, `ux`, `content`, `consistency`, `accessibility` or `other` |
| `severity` | yes | `high`, `medium` or `low` |
| `confidence` | yes | `high`, `medium` or `low` |
| `title` | yes | 1 to 120 characters |
| `detail` | yes | 1 to 1000 characters |
| `evidence` | yes | 1 to 500 characters: the exact quoted text, or the screenshot path and what it shows |
| `suggestion` | no | up to 500 characters |

## Writing it

- Escape double quotes inside a string (`\"`), and write valid JSON: no comments, no trailing commas.
- Keep the page text as the page has it. The CLI redacts URLs with credentials and sensitive query values before it stores the answer, so do not clean them yourself.
- When the review is merged from several reviewers, set `reviewer.model` to the model that did most of the page-by-page work.
- If the attach command exits 2, it lists every problem with its JSON path (`findings[2].category: ...`). Fix them all in the file and run the command again. Nothing was written to the report.
