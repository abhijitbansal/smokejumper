# Second job of the blind reviewer: setup is easy (rubric part 6)

S = {{REVIEW}}
S/setup.json holds the notes that the agents wrote about what got in their way, from both builds, shuffled, with the build names removed. Judge them without guessing the build.

For EVERY note:
- `kind`: "tool" (the QA tool, its messages, its docs or its skill caused it), "harness" (the agent's own program: read limits, permissions, subagents), "site" (the tested website), or "none" (praise, a neutral remark, a fragment, or a wish without an obstacle).
- For kind "tool": `obstacle`, a number that is the same for every note about the same obstacle, however it is worded; and `weight`, one per obstacle: 1 when a message of the tool itself solved it, 2 when it needed the docs, 3 when no setting solves it.
- A note that holds several obstacles gets the list of them: `obstacle` is always a list, empty for the other kinds.

Also give each obstacle a name of at most 12 words.

And give each obstacle a `step`. S/steps.json lists the ten steps of a site agent's work, each with its `id` and what happens in it. `step` is the id of the step at which the agent met the obstacle, or "none" when it belongs to none of them. One step per obstacle: when the notes show that it was met at several, take the first of them in the list. Do not split an obstacle for this, and do not let the step move your weight.

And say for each obstacle whether it `blocked` somebody, true or false. S/blocked.json says when it is true. Judge what the notes tell, not how annoying it sounds: an agent that read a message twice and went on was not blocked. Do not let it move your weight either.

Write {{LABELS}}/<your letter>/setup.json: {"notes":[{id,kind,obstacle:[...]}], "obstacles":[{n,name,weight,step,blocked,why}]}. Check with a script that every id is there once, that every obstacle number is defined and that every obstacle has a step and says `blocked`. Do not open the other reviewer's folder. Same rules as in BRIEF.md: report only, no git, no installs, no browser, no web requests, no subagents, no rm.

Report every issue you find, including ones you are uncertain about or consider low-severity. Do not filter for importance or confidence at this stage: a separate verification step will do that.
