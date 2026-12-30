---
"smokejumper": patch
---

- Changed: an AI review has fewer cards. Low findings about layout, looks and consistency share one line for each kind, with every page and every word kept. The agent sorts only the others. In the report each point of such a line has its own pictures.
- Changed: a card of an AI review that matters says what to do, also when the fault was found in a picture. Your agent writes it while it joins the answers (`fixes` in `answer.json`), and `review --ingest --check` names the cards that still have none.
