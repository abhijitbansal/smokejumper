# Second job of the blind reviewer: setup is easy (rubric part 6)

S = {{REVIEW}}
S/setup.json holds the notes that the agents wrote about what got in their way, from both builds, shuffled, with the build names removed. Judge them without guessing the build.

For EVERY note:
- `kind`: "tool" (the QA tool, its messages, its docs or its skill caused it), "harness" (the agent's own program: read limits, permissions, subagents), "site" (the tested website), or "none" (praise, a neutral remark, a fragment, or a wish without an obstacle).
- For kind "tool": `obstacle`, a number that is the same for every note about the same obstacle, however it is worded; and `weight`, one per obstacle: 1 when a message of the tool itself solved it, 2 when it needed the docs, 3 when no setting solves it.
- A note that holds several obstacles gets the list of them: `obstacle` is always a list, empty for the other kinds.

Also give each obstacle a name of at most 12 words.

Write {{LABELS}}/<your letter>/setup.json: {"notes":[{id,kind,obstacle:[...]}], "obstacles":[{n,name,weight,why}]}. Check with a script that every id is there once and that every obstacle number is defined. Do not open the other reviewer's folder. Same rules as in BRIEF.md: report only, no git, no installs, no browser, no web requests, no subagents, no rm.

Report every issue you find, including ones you are uncertain about or consider low-severity. Do not filter for importance or confidence at this stage: a separate verification step will do that.
