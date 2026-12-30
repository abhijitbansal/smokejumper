---
"smokejumper": patch
---

- Fixed: findings about missing security headers are no longer left out for a site whose form posts to another of its own hosts, for a sign-in that asks for the email first, or because of a cookie with a name such as `lang_session`.
- Fixed: text that is hidden on purpose is no longer called cut off, which failed the run: a skip link that shows only with the keyboard, and the word behind an icon.
- Fixed: a 401 is reported again when the page shows only an error message with nothing to click, or breaks on the answer.
- Fixed: your own script bundle on another domain is no longer listed last when it answers with an error status and the page stays blank without it.
- Fixed: "Unauthorized domain" is no longer explained as a visitor who is not signed in.
- Fixed: the line "Advice, which fails nothing" no longer counts what the list above it already shows, and two fixes with the same title say which page or element each is.
- New: a warning for an `impact.ignore` entry that starts with `!(`, which ignores nearly every file.
- Fixed: `report --zip` also takes out the path of a project outside your home folder and of the repository around it, and no longer rewrites routes such as `/home/node`.
- Fixed: a command whose output goes into `head` or another program that stops reading ends quietly, with its own exit code.
