---
"smokejumper": patch
---

- Changed: a thorough AI review costs less in Claude Code with the agent `smokejumper-reader`, which `skills install` writes and the plugin brings. Helpers on your strongest model read the pages, two each, and look at the pictures and the text of a page together; your own agent only joins what they found. On three sites this took 45 percent fewer tokens than the thorough review of 0.8.0, and it named as many of the listed problems (111, and 108 before). With general helpers in place of that agent it takes about as many tokens as before. An agent that cannot start helpers reads the files itself, one after the other.
- Changed: the estimate that `review` prints counts with these readers. Economy takes more tokens than thorough with the agent `smokejumper-reader`, nearly all on the small model, so it saves money and not tokens.
- Changed: small faults of one kind, such as misspelled words on several pages, make one card of the report that lists each with its page.
- Changed: `review --ingest --check` names the model that each answer file says it is from.
- Fixed: attaching a review with the answer of a picture job or `answer.json` left out now says so, with the pages nobody looked at. It was said for the page jobs of an economy review only.
- Changed: the agent file `smokejumper-reader` has new words, for both levels. `skills install` updates it unless you edited it.
- Fixed: what earlier reviews reported is found again after more than 20 runs that nobody reviewed. Before, those findings and the unchanged pages were forgotten without a word.
- Fixed: a review at the economy level counts its pages as read in whatever order the answer files are given.
- Fixed: picture answers older than 90 days are deleted when a pack is written too, and an answer is used again only for the very pictures it was given.
- Fixed: `review --fresh` no longer offers `--skip-unchanged`, which it refuses, and the line "packed 1 of 2 routes" counts the pages that `--skip-unchanged` left out.
