# Tests of the smokejumper skill

Five tasks a user could really type, for `skills/smokejumper`. They test the text of the skill with a model; `npx -y pnpm@12.23.0 eval` is another thing, it scores the code checks with no model.

They live here and not in `skills/smokejumper/evals/`, because that folder is copied to users.

| Case | What it holds the skill to |
| --- | --- |
| `did-my-fix-work` | the answer comes from `compare`, and "not checked in this run" is never called fixed |
| `is-the-blog-slower` | the answer comes from the runs on disk, and says how weak one sample is |
| `install-without-pnpm` | npm when the lockfile is pnpm's and pnpm is not there; one question, nothing installed before the yes |
| `qa-with-nobody-around` | fix, run again, show the fix by comparison; no model review without a person |
| `send-the-report` | the shareable copy, and what is in it |

Each case is a folder in the layout of `claude plugin eval` (`prompt.md`, `case.yaml`, `graders/`, `place-files.sh`). `files/` holds the projects; `files/shop/runs` is four real crawls of the fixture shop, cut to what the cases read.

Build the CLI first (`npx -y pnpm@12.23.0 build`): the cases link it in as the installed one. `qa-with-nobody-around` starts Chromium, so keep to the limit of five browsers (`AGENTS.md`), and use one run at a time for that case, because its server has a fixed port. `install-without-pnpm` needs a computer with no `pnpm` on its path.

`claude plugin eval . --scaffold --allow-tools Write,Edit,Bash` runs them with and without the skill. Those are billed model runs.
