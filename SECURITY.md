# Security policy

## Reporting a vulnerability

Report it in private: open the repository's **Security** tab on GitHub and choose **Report a vulnerability**
(<https://github.com/abhijitbansal/smokejumper/security/advisories/new>). Do not open a public issue for it.

Say what you ran, what you expected and what happened, with the smallest input that shows it. Expect a first answer
within seven days. A fix is released as a new version on npm, and the advisory is published with it.

## Supported versions

Only the latest release on npm ([`smokejumper`](https://www.npmjs.com/package/smokejumper)) gets security fixes.

## What counts

Smokejumper runs on a developer's computer and in CI, opens pages in a browser and writes reports. These are in scope:

- A page, a response or a peer that makes the CLI run code, write outside its run directory or the project, or use
  unbounded memory.
- A secret that the tool reads (a sign-in state, a header from the config, a token in a URL) and that then appears
  unredacted in `report.json`, `report.html`, `junit.xml`, `summary.md`, the terminal or a pull request comment. The
  shapes that redaction does not recognise are listed in [docs/checks.md](docs/checks.md#not-recognised); a new shape
  is welcome as an ordinary issue.
- `smokejumper auth` saving a sign-in for an origin the person did not name, or leaving a state file readable by
  other users.
- The bundled skill making an agent run something its instructions do not describe.

Out of scope: findings of the `security` check about your own app (that check is passive and advisory, and it is not
a scanner), and what the settings of a hostile config do as documented: it picks the address that is opened, the headers
that are sent and the sign-in script that runs. In scope: a config that runs code by being read, or that brings the value
of an environment variable into an error, a report or a pull request comment against what the docs say.

## Good to know

- A saved sign-in under `.auth/` is a credential. The CLI writes it with mode 0600 (which restricts nothing on
  Windows), and `init` adds `.auth/` to `.gitignore`. Use a test account.
- The traces of a signed-in run hold the session cookie, so never attach a run's `traces/` folder to an issue. The run log in `~/.smokejumper/logs` holds no header, cookie, body or page text.
- A config file is data: reading it runs no code. It still decides which address is opened, which headers are sent, which
  environment variables are read and which sign-in script runs, and that script is code. A command typed in a folder of a
  git repository uses the repository's config, from the working folder or from a folder above it up to the one that holds
  `.git`. The command prints `config: <path>` on stderr before it uses a file that is not in the working folder. So run
  commands only in a repository you trust, as with `npm install` or `make`. The search above the working folder follows git's `safe.directory` rules: it starts at the real path of the
  working folder, uses a folder or a config only when the user who runs the command owns it (a folder that everyone can write to,
  or that a group other than your own private group can write to, stops the walk; a config file that is writable the same way
  is refused; and a config that is a link is taken only when its target is a file of yours under the same folder, with no
  folder between them that others can write to), stops at
  `GIT_CEILING_DIRECTORIES` and at the `.git` folder, and is not done on Windows; `--config` never searches. A config in the working folder itself is loaded as before, with none of these checks. It says why
  when it stops where a file with a config name stands above (only the names are looked for; nothing is read): every command that would have used a config says so on stderr with the folder, the reason and the way out (run it from the project root, or pass `--config <path>`), as a warning or in its "no config" error. One gap remains: the file is checked and then read, so another process that can write to that
  folder can swap the file between the two steps. The folder is then not safe to share with that process anyway.
- Dependency install scripts are off, and dependencies are pinned to exact versions.
