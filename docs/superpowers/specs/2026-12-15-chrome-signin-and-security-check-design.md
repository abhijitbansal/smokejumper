# Sign-in from Chrome and a security check: design

Date: 2026-12-15. Branch: `worktree-v0.2.0` (ships with 0.2.0, PR #3). Owner decision, 2026-12-15: write the spec and plan and build both in this branch.

## Intent

Two gaps the owner named:

1. **Sites that need a login.** Today a spec opts into a named state (`auth: user`), and the state file comes from a `setup` script that types credentials. That fails for single sign-on, multi-factor sign-in and any site where nobody wants to write a script. The owner's `make-demo` skill (portable-artifacts) solves this by borrowing the sign-in of the Chrome the person already uses, over Chrome's remote debugging, for the listed origins only. Smokejumper should offer the same.
2. **Basic security monitoring.** Smokejumper sees every response and cookie of every page pass and reports nothing about them. It should flag the cheap, certain signals: a token in a URL, a secret in page text, cookies without flags, missing security headers, mixed content, and headers that give away the server.

## Goals

- One command saves a signed-in state from the person's running Chrome into `auth.<name>.storageState`, with no setup script.
- One command opens a window to sign in by hand, for sites that refuse copied cookies.
- A new code check, `security`, with no model, that reports on every page pass and never prints a secret.
- Both documented, in the skill, and covered by fixtures.

## Non-goals

- No penetration testing: no injected payloads, no fuzzing, no port scans, no request the page would not make itself.
- No dependency on an external scanner. No new npm dependency (Playwright's `connectOverCDP` is already there).
- No IndexedDB copy. No Firefox or Safari. No Chrome profile other than the default one.
- Page passes never run inside the person's Chrome. Chrome is read once; every run stays in the bundled Chromium.
- No change to how `setup` scripts work.

## Anti-goals

- A cookie, token or storage value printed to stdout, stderr, a report, a log or an error message.
- A cookie of an origin the project does not test copied to disk.
- A `security` finding that fails a build in 0.2.0 (it is new and unmeasured on real apps).
- A security check that is noisy enough to be switched off: one row per fix, as for other checks.

## Approaches

### Sign-in

| Approach | Trade-off |
| --- | --- |
| **A. Copy the session from Chrome into the existing `storageState` file (picked)** | Reuses every existing path (page passes, refresh, Lighthouse cookie hand-over). Chrome is touched for seconds. Fails for device-bound sessions and IndexedDB-only sign-ins, which the headed `login` covers. |
| B. Run the page passes inside the person's Chrome (`SMOKEJUMPER_BROWSER_WS` over CDP) | Works for device-bound sessions, but checks would run in a browser with extensions, the person's other tabs and a different Chromium build: findings stop being reproducible, and a run could touch their tabs. Rejected. |
| C. Read Chrome's cookie database from disk | Needs the keychain to decrypt, breaks per Chrome version, and reads the whole profile without the person seeing a dialog. Rejected. |

Picked A, with a headed `login` as the fallback, the same pair `make-demo` ships.

### Security check

| Approach | Trade-off |
| --- | --- |
| **A. A passive check plugin in `@smokejumper/checks` that listens to the page pass (picked)** | Same shape as `failed-requests` and `perf`: fixtures, eval, suppressions and the report work unchanged. Sees only what a page load shows. |
| B. Post-process `requests/*.json` in `analyze` | The request log keeps three response headers and no cookies by design, so most rules could not run without storing more secrets on disk. Rejected. |
| C. Wrap an external scanner (ZAP baseline) | A new heavy dependency and Docker; active by default. Rejected (D6, non-goal). |

## Part 1: `smokejumper auth`

A new command group in `packages/cli`. Lead's call: the name is `auth`, with two subcommands, because the config key and the spec key are both `auth`.

```text
smokejumper auth from-chrome <name> [--origin <origin>]... [--endpoint <port|address>] [--base-url <url>]
smokejumper auth login <name> [--origin <origin>]... [--base-url <url>]
```

Shared rules:

- `<name>` must be a key of the config's `auth`; otherwise exit 2 and list the keys. The state is written to that entry's `storageState`, atomically, mode 0600, folders created (reuse the writer in `packages/core/src/auth.ts`; extract it, do not copy it).
- Origins kept: the origin of `baseURL` (or `--base-url`), plus each `--origin`. An `--origin` must be an `http(s)` origin with no path; otherwise exit 2.
- An entry needs no `setup` for these commands. `init`'s template and the docs say so.
- After reading, **verify**: load `baseURL` once in the bundled Chromium with the new state, through the same `http` access options as a page pass. If it lands on a login path (`loginPaths`) or another origin, save nothing, leave any existing file as it was, and exit 1 with a fixed sentence that names the origin. If the page does not load at all, save and print a warning line. Skip the check when `baseURL`'s own path is a login path.
- Output: fixed words, the state's name, the origins and counts (`12 cookies, 2 origins with localStorage`). Never a value, a cookie name or text from the browser. Browser errors are mapped to fixed sentences.
- No prompt on stdin. Unknown flags are errors that list the accepted ones (exit 2).
- One browser at a time: the verify step launches the bundled Chromium the way other commands do.

`from-chrome`:

- Finds the endpoint from `DevToolsActivePort` in Chrome stable's default user-data folder (macOS, Linux, Windows paths), or from `--endpoint` (a port, or a `ws://`/`http://` address). Loopback only: any other host exits 2.
- Prints `Chrome will ask to allow remote debugging: choose Allow.` to stderr, then connects with `chromium.connectOverCDP`, with Playwright's defaults off so the person's browser settings are not changed. Waits 60 s for Allow; the read after that is cut at 30 s.
- Reads the default context's cookies and keeps only those the kept origins would be sent: a domain cookie when its domain covers a kept host, a host-only cookie for that exact host only. No path or port rule.
- Reads `localStorage` of each kept origin in one new tab whose every request is answered with an empty page, so no request reaches the site. Closes that tab, closes no other tab, and disconnects without closing Chrome.
- Failure sentences, each exit 1 with nothing saved: Chrome is not open or remote debugging is off (says to open `chrome://inspect/#remote-debugging` in Chrome 144 or later); the port file cannot be read (says to pass `--endpoint`); no answer to the Allow dialog; Chrome took too long; not signed in (the verify step).
- Port from `make-demo` (`skills/make-demo/scripts/lib/chrome-attach.mjs` in portable-artifacts, the owner's own code) into TypeScript, with its tests' cases; do not import it.

`login`:

- Launches the bundled Chromium headed with a fresh context, opens `baseURL`, and waits until the person closes the window (15 minute limit). Then saves the context's state cut to the kept origins, and runs the verify step.
- Exits 2 at once when there is no display to open a window on (CI): the message says to use a `setup` script there.

Expired states: when a page of a spec with `auth` lands on a login path and the state has no `setup`, the existing `page` finding's message gains one sentence: `Run smokejumper auth from-chrome <name> to sign in again.` Nothing else in the run changes.

Docs must say plainly: the state file is a credential (already 0600 and git-ignored under `.auth/`); while Chrome's remote debugging toggle is on, any local program can ask for the Allow dialog, so turn it off afterwards; device-bound sessions and IndexedDB-only sign-ins need `login`; use a test account where one exists.

## Part 2: the `security` check

A new `CheckId`, `'security'`, in `@smokejumper/checks` (it never imports `ai`). It listens to the responses of the page pass and reads the page after load. **Advisory in 0.2.0:** every finding has `gating: false`. Whether a rule may gate later is parked as P19 in `docs/decisions-pending.md`.

Rules. Each has a stable rule id in the finding, a fixture page that triggers it and one that must not:

| Rule id | Fires when | Severity | Must not fire when |
| --- | --- | --- | --- |
| `secret-in-url` | A request URL (any origin) carries a JWT-shaped value, or a query parameter with a credential name (reuse the name list of `redact.ts`) and a value of 16 or more characters, sent to an origin other than the page's | high | The parameter goes to the page's own origin or an `apiOrigins` host; short or empty values; `code`/`state` on a redirect back to the app |
| `secret-in-page` | The served HTML, an inline script or a console message holds a known secret shape: a PEM private key block, an AWS access key id, a GitHub token, a Stripe live secret key, a Slack token, a Google API key | high | A publishable key (`pk_live_`, `pk_test_`); the same shapes inside a `<code>`/`<pre>` documentation block marked `data-smokejumper-ignore`; test-mode Stripe keys |
| `mixed-content` | An `https` page requests an `http:` subresource or has a form whose `action` is `http:` | high | The page itself is `http` (a dev server); `http://localhost` links that are only anchors |
| `cookie-flags` | A `Set-Cookie` from the page's origin, on `https`, lacks `Secure`; or a cookie with a session-like name (`session`, `sid`, `auth`, `token`, `jwt`, any letter case) lacks `HttpOnly`; or any such cookie has no `SameSite` | medium | `http` on loopback for the `Secure` rule; cookies with a non-session name for `HttpOnly`; third-party cookies |
| `missing-headers` | The document response lacks one of: a `Content-Security-Policy`; clickjacking protection (`frame-ancestors` in the CSP or `X-Frame-Options`); `X-Content-Type-Options: nosniff`; `Strict-Transport-Security` (`https` only); `Referrer-Policy` | low | `--dev-server` runs for HSTS and CSP (dev servers rarely send them); a `<meta http-equiv>` CSP counts for the CSP rule but not for `frame-ancestors` |
| `open-cors` | A same-origin or `apiOrigins` response has `Access-Control-Allow-Origin: *` together with `Access-Control-Allow-Credentials: true`, or echoes an `Origin` it was not sent | medium | `*` without credentials on static assets |
| `server-disclosure` | A response from the page's origin has `X-Powered-By`, or a `Server`/`X-AspNet-Version` header with a version number | info | `Server: cloudflare` and other names with no version |

Rules for every finding:

- The message names the rule, the header or cookie **name**, and the URL with its value redacted through `redact.ts`. Never the secret itself: a matched secret is shown as its kind and its first 4 characters followed by `REDACTED` (for example `AWS access key id AKIA…REDACTED`).
- One finding per rule and target per page; the existing cross-route grouping ("one row per fix") must apply, because a missing header repeats on every route. Verify that it does and fix the grouping key if not.
- Suppression through the spec's existing `checks` and `allow` keys, like other checks; the config can switch the check off or switch off single rules (`checks.security.rules: { 'missing-headers': false }`). Unknown rule names are config errors that list the accepted ones.
- Fingerprints are stable across runs so `baseline` works.

Report and schema:

- `security` is a new value of the check id in `report.json`. `schemaVersion` stays 1 if the P4 `perf` precedent kept it (follow that precedent exactly); either way `docs/report-schema.md` gets a migration note.
- `report.html`: findings appear in the Findings tab under the check filter with no new tab. The Overview's advisory count includes them.
- `junit.xml`, `summary.md` and the PR comment treat it like other advisory findings.

Eval: `fixtures/buggy-shop` gets planted `security` bugs and traps in its manifest (`check: security`), scored in their own section like `perf`: recall 100 percent, 0 false positives, a finding need not gate to count. The existing sections' numbers must not change; if a planted page would add findings to another check, plant it on a page that is clean for the others. `held-out-vite` gets none in 0.2.0.

## Constraints

- AGENTS.md in full: package graph (D14), TDD with the `test-quality` skill, fixtures per check, exact dependency versions, no trailers, docs guardrail (`test/docs.test.ts`), generated `skills/smokejumper/references/commands.md`, README at most 120 lines.
- New decisions go in `docs/DECISIONS.md`: Part 1 uses D274 to D279, Part 2 uses D280 to D289.
- The security trigger of the review rules applies to all of Part 1 (authentication, cookies, file system) and to the redaction in Part 2.
- No network in unit tests: the Chrome attach is tested against a fake `connect` and a loopback browser server.

## Left to the builder

- Exit code for "nothing saved" (1 above) if the existing exit-code table says otherwise.
- File layout inside `packages/cli/src` and `packages/checks/src`, within the size limits.
- The exact regular expressions for secret shapes, each with a trigger and a must-not case.
- Whether `auth` subcommands need a `--json` output for agents (default: no).

## Lead's calls (not owner decisions)

- Command name `auth`, subcommands `from-chrome` and `login`.
- `security` is advisory only in 0.2.0; gating is P19.
- `login` is included although only Chrome borrowing was asked for, because copied cookies fail on device-bound sessions.
- Seven rules, passive only.
- Eval scores `security` on buggy-shop only.
