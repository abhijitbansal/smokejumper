---
description: Set the project up for QA (CLI, config, specs folder)
argument-hint: "[the address of the dev server]"
---

Load the skill `smokejumper` (`smokejumper:smokejumper` when it is installed as a plugin) and follow all its rules, also where this file says nothing. Every question the skill asks before it acts is still asked, and every answer is still the user's own. Typing this command is a yes to this one job and to nothing else: it does not allow pages to be sent to a model, and it does not allow a sign-in to be used.

The job: set the project up. Do "Check the CLI is there" in the skill, then step 0 of references/qa-change.md (the config and the specs folder). Run no test and no crawl, and offer none: step 0 of qa-change.md offers a crawl after a no to `init`, and this job does not. The user typed: $ARGUMENTS
