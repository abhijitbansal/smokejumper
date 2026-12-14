---
'smokejumper': minor
---

- `smokejumper skills install` copies the bundled agent skill into `.claude/skills/` and `.agents/skills/` (`--global` for the home folders); `smokejumper skills status` says whether an installed copy is current, outdated, modified or missing. A file you edited is never overwritten without `--force`.
- The two skills are now one `smokejumper` skill with references (QA a change, review like a manual tester, every command and flag). An old `smokejumper-review` folder is named obsolete and left for you to delete.
- The README is a short overview; the walkthrough moved to `docs/quickstart.md`.
