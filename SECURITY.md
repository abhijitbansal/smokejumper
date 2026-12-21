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
a scanner), and anything that needs a person to run a hostile config file, since a config file is code.

## Good to know

- A saved sign-in under `.auth/` is a credential. The CLI writes it with mode 0600 (which restricts nothing on
  Windows), and `init` adds `.auth/` to `.gitignore`. Use a test account.
- The traces of a signed-in run hold the session cookie, so never attach a run's `traces/` folder to an issue. The run log in `~/.smokejumper/logs` holds no header, cookie, body or page text.
- Dependency install scripts are off, and dependencies are pinned to exact versions.
