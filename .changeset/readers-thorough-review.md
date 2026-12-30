---
"smokejumper": patch
---

- Changed: a thorough AI review costs less. Helpers on your strongest model read the pages, two each, and look at the pictures and the text of a page together; your own agent only joins what they found. On three sites this took 45 percent fewer tokens than the thorough review of 0.8.0, and it named as many of the listed problems (111, and 108 before). An agent that cannot start helpers reads the files itself, one after the other.
- Changed: the estimate that `review` prints counts with these readers. Economy now takes more tokens than thorough, nearly all on the small model, so it saves money and not tokens.
- Changed: small faults of one kind, such as misspelled words on several pages, make one card of the report that lists each with its page.
- Changed: `review --ingest --check` names the model that each answer file says it is from.
- Fixed: attaching a review with the answer of a picture job or `answer.json` left out now says so, with the pages nobody looked at. It was said for the page jobs of an economy review only.
- Changed: the agent file `smokejumper-reader` has new words, for both levels. `skills install` updates it unless you edited it.
