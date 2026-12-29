# The level of a review: what it costs and who reads

The table under "Which model" in [SKILL.md](../SKILL.md) says which model does which work. This file says how to choose a level with the user, and what to do when a model is not there. All of it comes after the yes to send pages, and never replaces it.

## Show the cost, then ask

`smokejumper review '<run directory>'` prints an estimate for each level before anything is read. Show the user those lines as printed: in tokens, never as money. Then ask: "Thorough, economy, or the code checks only?" Say with it what they get:

- **Thorough** is the level our score is measured at.
- **Economy** has helpers on a small model read the pages and the pictures, and you join their answers. It finds fewer faults: on ten picture jobs of five sites it named 24 of the problems people had listed, the thorough level 80, and on one whole site 8 where thorough named 17. About as many of its findings were real.
- **Code checks only** is a no to the review: record it with `smokejumper review '<run directory>' --not-run declined`.

Ask also for a public site. Leave the question out only when the user named a level in this conversation, and show the lines all the same. No answer is a no.

For economy, write the pack again with `--level economy` and follow its `pack.md`.

## Try the small model first

Give it one tiny job: open one screenshot of the run and say in one line what it shows. When that fails, say so and ask: the thorough level (write the pack again without `--level economy`), or no review. Never fall back in silence.

## Know your host

- The small model is one that reads images. When you cannot tell which that is in your host, ask the user once.
- Economy needs helpers whose model you can choose. When your host has none, or gives them your own model, say that economy would save little there. The user can change the model of the session.
- Never say that a model was switched unless the host shows it. Write into `reviewer.model` the model that read, not the one you asked for.
- In Claude Code, the agent `smokejumper-reader` (written by `skills install`; `smokejumper:smokejumper-reader` from the plugin) can only read and write files and starts with less to read. The estimate for economy counts with it: a general helper adds about 0.1 M tokens a job. Give it the path of one job file and nothing else. It is for the economy level only.
- A host that takes only so many pictures at once: `--max-pictures <n>` makes smaller jobs.
- With no model that reads images: a text-only review of the page snapshots, when the user wants it.

## When a larger model helps

It settles one open question about one finding, such as whether a text is really cut off. It is no answer to a sign-in page, a picture that is missing or a file the attach refused: tell the user of the first two, and mend the file.
