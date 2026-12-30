# The level of a review: what it costs and who reads

The table under "Which model" in [SKILL.md](../SKILL.md) says which model does which work. This file says how to choose a level with the user, and what to do when a model is not there. All of it comes after the yes to send pages, and never replaces it.

## Show the cost, then ask

`smokejumper review '<run directory>'` prints an estimate for each level before anything is read. Show the user those lines as printed: in tokens, never as money. Then ask: "Thorough, economy, or the code checks only?" Say with it what they get:

- **Thorough** has helpers on your strongest model read the pages with their pictures, two pages each, and you join their answers. It is the level our score is measured at.
- **Economy** has helpers on a small model read the texts and, apart from them, the pictures, and you join their answers. It finds fewer faults: on ten picture jobs of five sites it named 24 of the problems people had listed, the thorough level 80, and on one whole site 8 where thorough named 17. About as many of its findings were real. It takes more tokens in all, nearly all of them on the small model, so it saves money and not tokens.
- **Code checks only** is a no to the review: record it with `smokejumper review '<run directory>' --not-run declined`.

Ask also for a public site. Leave the question out only when the user named a level in this conversation, and show the lines all the same. No answer is a no.

For economy, write the pack again with `--level economy` and every flag it was built with, and follow its `pack.md`.

## Try the small model first

Give it one tiny job: open one screenshot of the run and say in one line what it shows. When that fails, say so and ask: the thorough level (write the pack again without `--level economy`, with its other flags), or no review. Never fall back in silence.

## Know your host

- The small model is one that reads images. When you cannot tell which that is in your host, ask the user once.
- Both levels want helpers whose model you can choose. Without helpers you read the files yourself, one after the other: the estimate does not hold then, because you carry all you read. When your host gives helpers your own model, say that economy would save nothing there. The user can change the model of the session.
- Never say that a model was switched unless the host shows it. Write into `reviewer.model` the model that read, not the one you asked for.
- In Claude Code, the agent `smokejumper-reader` (written by `skills install`; `smokejumper:smokejumper-reader` from the plugin) can only read and write files and starts with less to read. The estimates count with it: a general helper adds about 0.1 M tokens a job. Give it the path of one file and nothing else. Its own file names the small model, so name the model when you start it for a thorough review.
- A host that takes only so many pictures at once: `--max-pictures <n>` makes smaller picture jobs. It bounds a picture job, not what the reader opens after it: other sizes, further addresses of a route and the ends of journeys come on top.
- With no model that reads images: a text-only review of the page snapshots, when the user wants it.

## When a larger model helps

It settles one open question about one finding, such as whether a text is really cut off. It is no answer to a sign-in page, a picture that is missing or a file the attach refused: tell the user of the first two, and mend the file.

## When nothing is left to read

With `--skip-unchanged`, `review` exits 2 with "nothing to review" when every page is as an earlier review read it. That is good news and no failure: tell the user that no page changed since, and that the earlier report still holds. Ask whether they want the pages read anew (the same command without `--skip-unchanged`), and write no review otherwise.
