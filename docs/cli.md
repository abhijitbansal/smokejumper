# CLI reference

Run commands with `npx smokejumper <command>` from the directory that holds `smokejumper.config.ts`, or point at it with `--cwd` or `--config`. `npx smokejumper <command> --help` prints the options of one command; the help texts below are copied from the built CLI at 80 columns.

The CLI never prompts. A missing argument, an unknown command or an unknown flag is an error that exits 2 and lists what is accepted. For example, `run` with `--dev-server` mistyped:

```text
error: unknown option '--dev-sever'
(Did you mean --dev-server?)
accepted options for run: --spec <glob>, --tag <tag>, --base-url <url>, --dev-server, --lighthouse, --json, --no-model, --no-judge, --changed, --base <ref>, --head <ref>, --allow-empty, --run-id <name>, -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose
```

## Global options

```text
Usage: smokejumper [options] [command]

QA agent for web apps: crawl or spec-run an app and gate on code checks

Options:
  -V, --version               output the version number
  --config <file>             path to the config file (default:
                              smokejumper.config.* in --cwd)
  --cwd <dir>                 working directory (default: the current directory)
  --quiet                     print only the verdict and the report path
  --verbose                   print warnings and stack traces
  -h, --help                  display help for command

Commands:
  init [options]              write a starter config, the specs folder, an auth
                              setup stub and .gitignore lines (never overwrites)
  auth                        save a signed-in browser state for specs that set
                              auth, with no setup script
  crawl [options] <url>       crawl a site (same origin) and run the code
                              checks; no specs needed
  impact [options]            print the specs a git diff affects and why (no
                              browser, never fails a change)
  routes [options]            list every route the CLI can find, with its
                              sources and the spec that covers it
  run [options]               run code checks, flows and the advisory judge for
                              the specs in the config
  baseline [options]          record the current findings so that later runs
                              fail only on new ones
  report [options] [run]      open the HTML report of a run (prints its path
                              with --print, in CI, or when stdout is not a
                              terminal)
  runs [options]              list the runs in the runs directory, newest first
  logs                        read the run logs in your home folder
  review [options] [run]      write a review pack for a run: screenshots, page
                              text and what the code checks found, for an agent
                              to review like a manual tester
  analyze [options] [run]     compute network and performance statistics for a
                              run, compare them with an earlier run, and write a
                              pack for an agent to find anomalies
  compare [options] [run]     compare a run with an earlier one, print what is
                              new, fixed and slower, and draw the report again
                              with that comparison first
  history [options]           list the runs of the latest run's group (or site)
                              over time, or one route with LCP, CLS, INP and
                              transfer per screen size
  plan [options] [routes...]  draft a spec (status: draft) for each route that
                              has none; never overwrites an existing spec
  spec                        show or accept the spec edits that a review
                              proposed
  comment [options]           create or update the smokejumper comment on a pull
                              request from a report.json (token from
                              GITHUB_TOKEN)
  skills                      install the bundled agent skills into a project,
                              or check the installed copies
  help [command]              display help for command
```

- Global options work before or after the command: `npx smokejumper --cwd apps/web run` and `npx smokejumper run --cwd apps/web` are the same.
- `--config <file>`: the config file, relative to the working directory. Its directory becomes the project root. `init` takes no `--config`.
- `--cwd <dir>`: the working directory, where the config is looked for (default: the current directory).
- `--quiet`: `run` and `crawl` print only the verdict line and the report path; `init` leaves out its closing hint.
- `--verbose`: the summary lists every warning, a pass's warnings also stream to stderr as `debug: <label>: <warning>` while the run goes on (the label is the one in the progress line: `/checkout@375`, `/checkout@1440:flows`), and an unexpected error prints its stack trace.
- **Two layouts on stderr (D340).** The eight commands that write a [run log](#the-run-log) print either the plain lines or the rich layout, and the CLI decides from the environment, never from who is reading. The **rich** layout is colour on the lines that carry a label (`warning:`, `error:`, `debug:`, the verdict word, the `impact:`, `baseline:`, `plan --pack:`, `crawl:` and `round <n>:` prefixes), a banner that opens a `run`, `crawl` or `baseline`, a live progress area (see Progress below), a header line and a result line for `plan`, `review`, `analyze`, `auth from-chrome` and `auth login`; every other line is the plain line, word for word. It is used only when stderr is a terminal and none of these holds: `CI` is set (not empty, `0` or `false`), `SMOKEJUMPER_PLAIN` is set (the same rule), `--json` or `--quiet` is given, `TERM` is `dumb`, the terminal is under 40 columns wide or under 8 rows high. Otherwise the layout is **plain**: the lines are exactly the lines this page and the skill describe, with no escape sequence, and `FORCE_COLOR` does not change that. `--json`, `--quiet`, `CI`, `SMOKEJUMPER_PLAIN=1` and a pipe all give the plain lines.
- **Colour and glyphs, in the rich layout only.** `NO_COLOR` (not empty) turns colour off; `FORCE_COLOR` (not empty) wins over it, and `0` or `false` turns colour off. A locale (`LC_ALL`, then `LC_CTYPE`, then `LANG`, the first that is set and not empty) that does not name UTF-8, and a Windows terminal with neither `WT_SESSION` nor `TERM_PROGRAM`, get ASCII glyphs in place of the Unicode ones. Stdout is never styled: `--json` output, the path `report --print` writes and every other line on stdout are the same bytes in every layout. The `report:` and `shareable copy:` lines are the same bytes in both layouts, whole path included.
- Progress: `run` and `crawl` print one stderr line per finished pass, `[12/42] /checkout@375 2 findings 1.8s` (a flow pass reads `/checkout@1440:flows`; a pass skipped for the time budget reads `skipped (time budget)`; a crawl names the page by its path and query, `/p/1@1440` and `/p/2@1440` for two pages of one route `/p/[id]`, and `run` names the route). The first number is the order of finishing; the total is the passes scheduled so far, which in a crawl grows by one round at a time. A crawl also prints `round 2: 14 new pages` before the passes of each round. `--quiet` leaves all of it out, and `--json` keeps stdout to the report (progress goes to stderr).
- **A header and a result line (the rich layout, D349).** `plan`, `review`, `analyze`, `auth from-chrome` and `auth login` print no banner and no box, so on a terminal they get one line before the command starts, `▲ smokejumper <version>  <command>` (`▲ smokejumper 0.3.0  review`), and one line when it ends: `✓ done in 12.3s` for exit 0, `✗ exit <code> after 12.3s` for any other code (green and red when colour is on; `ok` and `x` replace the marks without unicode). The line sits after the command's own stderr lines, and the time is to a tenth of a second. What the command writes to stdout (a path, a `saved` line) is written as it is in both layouts, and the plain layout has neither line. `run` and `crawl` have the banner and the box, and `baseline` the banner and the live area of `run`; its `baseline: wrote <n> findings to <file>`, `baseline: kept ...` and `baseline: pruned ...` lines have the prefix dimmed like the other progress lines.
- **Progress on a terminal (the rich layout).** `run`, `crawl` and `baseline` open with a banner: `▲ smokejumper <version>  <command>`, the target with the number of specs (or, for a crawl, the page limit and the number of screen sizes), the commit and branch (with `dirty: <n> files not committed` when the working tree has changes, or `uncommitted changes not checked` when git was too slow to say). Under the banner a live area is redrawn in place, about ten times a second: a spinner, a bar `[████░░░░] 12/42`, the time elapsed, an estimate of the time left once 3 passes have finished (for a crawl, the time left in the current round), and the up to four passes now running, the longest-running first. Each finished pass leaves one line above the area: `✓ /checkout@375  0 findings  1.8s`, `⚠ /checkout@375  2 findings  2.1s`, `✗ /checkout@375  did not load  30.0s` or `– /checkout@375  skipped (time budget)`. Warnings and errors print above the area, and the area is erased before the summary. A pipe, `CI`, `SMOKEJUMPER_PLAIN=1`, `--json`, `--quiet` and a terminal under 40 columns or 8 rows keep the line per pass described above, with no escape sequence. A terminal made smaller than that during a run loses the area (finished passes and warnings still print, one line each) until it is large enough again. Two limits are known and not fixed: a window made narrower during a run makes the terminal re-wrap the lines already drawn, so one stale frame can stay above the area (every later frame fits the new width); and text that reaches the same terminal without going through the CLI shifts the cursor, so the next redraw removes that text and can leave part of an old frame above it. Such text is a warning that Node prints itself (`(node:1234) Warning: ...`), Playwright's output when `DEBUG` is set, and a line on stdout when stdout is the same terminal; the next frame is whole again.
- Running `npx smokejumper` with no command prints this help.

## init

```text
Usage: smokejumper init [options]

write a starter config, the specs folder, an auth setup stub and .gitignore
lines (never overwrites)

Options:
  --framework <name>  impact-map adapter: nextjs-app, astro, vite or generic
                      (default: detected from package.json and app/)
  -h, --help          display help for command
```

Writes these files into the working directory, and never overwrites one:

| File | What it is |
| --- | --- |
| `smokejumper.config.ts` | The config: `baseURL` from `PREVIEW_URL` or the framework's dev-server URL (`http://localhost:3000`; `http://localhost:4321` for `astro`, `http://localhost:5173` for `vite`), the framework, and an `auth.user` entry. Skipped when any `smokejumper.config.{ts,mts,mjs,js}` exists. |
| `smokejumper/specs/.gitkeep` | Keeps the empty specs folder in git. |
| `smokejumper/specs/specs.yaml` | Holds the legend of the spec keys (a block of comment lines that says what each key is for and who may change it) and no spec. The project loads no spec and no error from it, and the first `plan` adds its draft under the legend. A file that exists is listed as skipped and is not read or changed. See [specs.md](specs.md#comments-in-a-spec-file). |
| `smokejumper/auth.setup.ts` | A sign-in script stub for specs with `auth: user`. |
| `.gitignore` | Gets `**/.smokejumper/runs/` and `.auth/` under a `# smokejumper` header, unless they are already listed (or negated). |

- The framework is `nextjs-app` when `package.json` lists `next` (in `dependencies` or `devDependencies`) and `app/` or `src/app/` is a directory. Without `next`, it is `astro` when `package.json` lists `astro`, else `vite` when it lists `vite`; otherwise `generic` (a Next.js project with no `app/` stays `generic`, even if it lists `vite`). `--framework nextjs-app`, `astro`, `vite` or `generic` overrides the detection. The first stdout line names the framework written and why, for example `created smokejumper.config.mts (framework astro: astro is a dependency)`. When a config already exists, `init` does not rewrite it and instead prints `framework <name> (from <file>)` after the `skipped` line, so you can see which adapter `run --changed` will use; if the existing config cannot be loaded, it prints no such line, writes `warning: could not read the existing config to name its framework: <message>` to stderr and carries on.
- stdout gets one line per file, `created <file>` or `skipped <file> (<why>)`, then three `next:` lines when the config was created (not with `--quiet`): `next: start your app, then run npx smokejumper crawl http://localhost:3000`, `next: or draft a spec for a page with npx smokejumper plan http://localhost:3000` and `next: install the agent skills: npx smokejumper skills install`. The URL is the one written into the config: port 4321 for `astro` and 5173 for `vite`.
- `init` writes no CI workflow: CI support (a GitHub Action) is not released (D196). A workflow the project already has is left alone and not mentioned.
- Exit 0, or 2 for a bad `--framework`, a `--config` flag, a missing directory or a file that cannot be written.

## auth

```text
Usage: smokejumper auth [options] [command]

save a signed-in browser state for specs that set auth, with no setup script

Options:
  -h, --help                    display help for command

Commands:
  from-chrome [options] <name>  copy the sign-in of your running Chrome into an
                                auth state's storageState file (Chrome asks you
                                to allow it)
  login [options] <name>        open a browser window to sign in by hand, and
                                save the state when you close the window
  help [command]                display help for command
```

```text
Usage: smokejumper auth from-chrome [options] <name>

copy the sign-in of your running Chrome into an auth state's storageState file
(Chrome asks you to allow it)

Arguments:
  name                  a key of the config's auth

Options:
  --origin <origin>     also keep the cookies and localStorage of this origin
                        (repeat it for more)
  --endpoint <address>  Chrome's remote debugging port, or its ws:// or http://
                        address on this computer (default: Chrome's
                        DevToolsActivePort file)
  --default-port        when DevToolsActivePort gives no Chrome, use a browser
                        on port 9222; such a browser may copy with no Allow
                        dialog
  --base-url <url>      override baseURL from the config
  -h, --help            display help for command
```

```text
Usage: smokejumper auth login [options] <name>

open a browser window to sign in by hand, and save the state when you close the
window

Arguments:
  name               a key of the config's auth

Options:
  --origin <origin>  also keep the cookies and localStorage of this origin
                     (repeat it for more)
  --base-url <url>   override baseURL from the config
  -h, --help         display help for command
```

Both subcommands write the `storageState` file of one [`auth`](config.md) entry, so that a spec with `auth: <name>` runs signed in. Use `from-chrome` when you are already signed in in your own Chrome, and `login` when the site does not accept a copied sign-in.

- `<name>` is a key of the config's `auth`. An unknown one exits 2 with `unknown auth state "<name>"; accepted names (config.auth keys): <keys>`. The entry needs no `setup` script.
- What is kept: the sign-in of the origin of `baseURL` (or `--base-url`), and of each `--origin`. Cookies have no port rule: for `http://localhost:3000` the cookies of every other project on `localhost` are saved too. A partitioned cookie is left out unless it was set inside the site of a kept origin, and so is one whose partition Chrome cannot name. An `--origin` is an `http(s)` origin with no path, such as `https://app.example.com`; anything else exits 2. Name the sign-in's own origin here when it is not the app's.
- `--endpoint`: a port, or a `ws://` or `http://` address on this computer (`127.0.0.1`, `localhost` or `[::1]`). Another host exits 2. For an `http://` address the command asks `/json/version` for the browser's address, follows no redirect, asks no proxy and refuses an answer that names another computer, or the same computer at another port than the one asked (a Chrome names the port it was reached on, so another port is a program that points at one it is not); an answer of more than 65,536 characters (counted as characters, not bytes, so a multibyte answer may be up to about 192 KiB), or none within 5 s, is dropped. For a port (and for a `ws://` address that ends in `/devtools/browser`, with no browser id) it asks the same way first, to find the address to connect to. For every form, a `ws://` address with a browser id included (the form a `--remote-debugging-port` browser publishes at `/json/version`), it also asks `/json/version` of the same host and port before the copy, for the line it prints only; the connection stays one WebSocket, to the address as typed. A Chrome that you started with `--remote-debugging-port` answers, and such a browser hands the session over with no Allow dialog, so when it names a `ws:` address on this computer at that port the command prints `Chrome: --endpoint answers at <host:port>: <browser name>. This browser may show no Allow dialog; the copy starts now.` (the name cut at 80 characters and redacted) instead of `Chrome will ask to allow remote debugging`. A browser that answers over http with a readable version (a 200 with JSON) and no address (Chrome's own toggle) gets `Chrome will ask to allow remote debugging: choose Allow.`, the only answer that does. When nothing answers, or the answer cannot be read (not a 200, not JSON or not a JSON object, an address that is not text, more than 65,536 characters, or none within 5 s), the command cannot tell whether a dialog follows: it prints `Chrome: --endpoint at <host:port>: This browser did not say whether it shows an Allow dialog; the copy starts now.` and promises none. An answer that names another computer or another port is refused in every form, a `ws://` address with a browser id too, before any connection is opened (exit 1, `the endpoint did not give a Chrome address on this computer; nothing saved` or `the endpoint named a Chrome on another port than the one asked; nothing saved`). The skill adds `--endpoint` only after the user's yes (D323). When that gives no address it connects to the address without an id, `ws://127.0.0.1:<port>/devtools/browser` for a port: the form meant for Chrome's remote-debugging toggle (not yet tried against a real one). It opens one WebSocket and tries no second one after a refusal, so you are not asked again after a Deny. The connection is a small WebSocket client of the CLI's own. It asks for no extension, so no compressed message is ever inflated, and it refuses a handshake reply that names an extension or a subprotocol. It cuts the socket when one message is more than 32 MiB or comes in more than 16,384 frames (Chrome's reply for a large profile is a few MB), at a compressed, masked or binary frame, at text that is not UTF-8 or any other break of the protocol, and when more than 1 MiB waits to be sent because the other side reads nothing. Over one connection it also cuts past 256 MiB of messages or 100,000 frames, past 256 commands waiting for an answer, and at a message with more than 500,000 commas and opening brackets outside its texts, before that message is parsed (a full cookie jar and five origins of 20,046 `localStorage` entries at their storage quota took 42.4 MiB in 107 frames, at most 60,146 of those in one message). It refuses an id over 256 characters, more than 64 load events of one page, more than 20,000 cookies, a cookie it would save with a field of the wrong type or a name, value, domain or path over 8,192 characters, more than 100,000 `localStorage` entries of one origin, and an entry that is not a name and a value of at most 8,388,608 characters each; then nothing is saved. It also stops, with `the sign-in is too large to save`, as soon as what it keeps over all origins and cookies passes 64,000,000 bytes written, which is about twelve origins at Chrome's quota when their text is ASCII (text of 3-byte characters, such as `€`, counts three times, so about four origins; a profile that saved under the old character count may now be refused); the profile above keeps about 34.7 million (28,251,140 characters, plus 64 for each of its 100,230 entries and 550 cookies, counted as if its text held no escape; computed from those sizes, not measured by a run). Bytes written means the length in the state file: each name, value, domain, path and partition site as JSON writes it, in UTF-8, with a quote, a backslash or a control character as an escape (2 or 6 bytes) and a lone surrogate as 6, plus 64 for each entry and each cookie. The cap bounds those counted strings, not the size of the file: the fixed fields of the file are not counted in full, about 1 byte an entry past the 64 and 120 to 200 bytes a cookie, so 20,000 cookies make a file about 4 MB past the cap (measured by a review with a probe that writes the state as the command does), and the largest file is estimated, not measured, at about 69 MB. After the sign-in check passes, the file saved is the state of the check browser, which the cap does not bound: it bounds what is read from Chrome. A profile past one of these limits cannot be copied: sign in with `auth login` instead. These limits are not a promise of little memory: the largest read that succeeded in a review probe, before the cap counted bytes written and with large replies within all of the limits, took the process to 1,607 MiB and wrote a 254 MiB state file; a read of that kind (8 origins of one value of 5,200,000 lone surrogates each) is now refused at the third origin, measured for the read alone, not for a save, and the probe itself was not run again. So use `--endpoint` only for a port that is Chrome's own. The handshake follows no redirect, and neither it nor the lookup goes through a proxy, also when Node is told to use one (`NODE_USE_ENV_PROXY`, `--use-env-proxy`).
- Without `--endpoint`, the port is read from `DevToolsActivePort` in Chrome's user-data folder: `~/Library/Application Support/Google/Chrome` on macOS, `~/.config/google-chrome` on Linux, `%LOCALAPPDATA%\Google\Chrome\User Data` on Windows. Chrome writes it while remote debugging is on: open `chrome://inspect/#remote-debugging` in Chrome 144 or later and turn it on. When that file is missing or unreadable, the command exits 1 and says so, naming `--default-port`; it sends no request to port 9222.
- `--default-port`: add it only after the user said yes (an agent cannot ask from inside the command). A browser started with `--remote-debugging-port=9222` answers with no Allow dialog, so such a copy may happen without the person seeing a prompt. With the flag, when `DevToolsActivePort` is missing or unreadable, the command asks port 9222 (`/json/version`, the same address checks as `--endpoint`, so the port named must be the port asked). It prints `Chrome: using port 9222 (DevToolsActivePort was not found): <browser name>. This browser may show no Allow dialog; the copy starts now.` instead of `Chrome will ask to allow remote debugging`; the browser name is the `Browser` field of `/json/version`, cut at 80 characters and redacted. When the file names a port where nothing listens (the connection is refused outright), it makes one more attempt at 9222 and says `Chrome: nothing listens on port <port> from DevToolsActivePort, so no Allow dialog is coming from it; using port 9222: ...` (the `Chrome will ask` line was printed before the first attempt); without the flag it exits 1 and names the flag. A Deny, a timeout or any other failure is final, with no second connection (the one-WebSocket rule above), and a typed `--endpoint` never goes to another port. When nothing answers on 9222 it exits 1 with `Chrome is not open for this, ...`.
- The order of ports: a typed `--endpoint` is the only address tried; without it, the port of `DevToolsActivePort`; and port 9222 only with `--default-port`, and only when that file gave no Chrome. No other port is tried.
- Before it asks Chrome, the command prints on stderr the origins it will read and the file it will write. The origins come from the repository's config: check them before you choose Allow.
- Then, still before the Allow prompt, a preflight: a browser that the CLI starts, with no cookie and no saved state, visits `baseURL` once. It carries the config's [`http.headers` and `http.credentials`](config.md#http) for the origin of `baseURL` only, so a protected preview answers. With such headers or credentials set it first asks `baseURL` by hand, hop by hop, and does not load a chain that leaves the origin (that is `elsewhere` or `moved`, with the other origin never requested) or one that reaches a logout or delete path or cannot be followed to its end (`unreachable`); with none set it does not (the limit that Playwright gives headers to the hops of a redirect is then moot, and see the `http` section for a page's own requests). It looks where the visit ended after `load` and again once the network was idle (up to 10 s), as the check after the copy does, so an app that loads and then sends the browser to its identity provider by script counts as another host. It prints one line to stderr, and the command goes on in every case; it is advice, never a gate:
  - `baseURL asks for a sign-in: the copy can be checked`: the visit landed on a login path of `loginPaths`, or the document answered 401 or 403.
  - `baseURL opens without a sign-in: the check after the copy cannot prove the sign-in works`: nothing asked for a sign-in, so the check passes with or without the copy.
  - `the sign-in page is on <origin>: ask the user whether to add --origin <origin>`: the visit ended at another host. The line names the origin only, never the path or the query of the identity provider's URL. See the `--origin` rule below. When that origin is already kept (a `--origin` of it was given), the line is `the sign-in page is on <origin>, which --origin already keeps` and nothing is asked.
  - `baseURL answers at <origin>: set baseURL to it`: the same site under another scheme or with `www.` added or dropped. After a move from `https://` to `http://` it says `baseURL answers at <origin> over plain http: check the address` and suggests no `baseURL`, because `http.headers` would then go in clear text.
  - `baseURL did not answer; continuing`: the browser did not start, the page did not load within 15 s, or it answered with an error status other than 401 or 403. Nothing is said of a sign-in then. No line is printed when `baseURL` is itself a login path: the check after the copy does not visit it either.
- The preflight and the check after the copy each carry the safety rule of [Signed-in safety](#signed-in-safety) for their own page loads: a request of the page (a framework prefetch, a script's `fetch`) to a logout or delete path on `baseURL`'s origin, or on any origin that a cookie of the context reaches, is answered with an empty `204` and never reaches the server, so a copy of your Chrome session is not used to log you out (D323). The visit of `baseURL` itself is let through.
- `--origin` for another host: when the preflight or the check names a host that holds the sign-in (an identity provider), the agent asks the user whether to add `--origin <origin>`; one yes per host. Saying yes saves that provider's session into the state file, and that session can sign in to every app behind the provider, not only this one: use a test account.
- `sessionStorage` is not copied: for an app that keeps its tokens there (MSAL does), use smokejumper auth login.
- Chrome asks to allow the connection; choose Allow. The command waits 60 s for that answer. After it, the read gets 30 s. Close any open dialog of the app itself first: it may hold the read until it times out. With several Chrome profiles open, which one answers is not checked.
- The check below runs in a browser that the CLI starts itself. With `SMOKEJUMPER_BROWSER_WS` set, `from-chrome` exits 2: an address there, even one on this computer, can send your sign-in on to another. That browser follows the proxy of the system or of the environment (`http_proxy`, `https_proxy` and `no_proxy` on Linux, the system settings on macOS and Windows), as your own Chrome does: the check visits `baseURL` with the copied cookies through it, and for an `http://` `baseURL` the proxy sees them in clear text. It is not switched off, because a person who needs a proxy to reach `baseURL` could then not run the check (D295). Use an `https://` `baseURL`, or a proxy you trust.
- What is read: Chrome hands over every cookie of the profile. They are held in memory and cut at once to those of the kept origins; nothing else of them is kept, written or printed. The `localStorage` of each kept origin is read through one tab that the command opens and closes. The command attaches to that tab and to no other, so a dialog in one of your tabs stays yours to answer. The tab bypasses the site's service worker and every request of it is answered with an empty page, so no script of the site runs in it and it sends no page request to the site. The visit may show up in Chrome's history (not checked). An origin whose `localStorage` cannot be read, or that turns out to be another origin, is left out and counted in a `warning:` line. After any attempt to connect, the command reminds you how to turn remote debugging off. IndexedDB is not read. No other tab is opened or closed, and Chrome is disconnected, never closed.
- When the 30 s end while Chrome is still opening that tab, the command waits 5 s more for it and closes it. A tab that Chrome opens later than that may stay open as an empty tab: nothing can close it after the disconnect.
- Ctrl-C, SIGTERM or SIGHUP while the command waits for Chrome, reads it or checks the new sign-in (below) closes the tab or the check browser, saves nothing, leaves an existing file as it was and exits 1 with `interrupted; nothing saved`. The check browser is launched without Playwright's own handlers of these signals, which only close the browser and would let the command go on to save. A second signal ends the process at once. A signal that arrives while the file is being written does not stop that write. A disconnect that takes more than 5 s is given up and the process is ended.
- The tab can stay open when the process is killed outright (`SIGKILL`), when a second signal ends it or when Chrome takes more than 5 s to close it. Chrome then stops answering it with the empty page, and may load the site's own page in it, with your cookies (not checked).
- Before the file is written, `baseURL` is first asked by hand with the new state, hop by hop: a chain that leaves the origin is refused as another origin without the browser going there (the identity provider is never requested; this holds when `--origin` already keeps that origin too, because the check never sends the sign-in through a redirect to another origin, so a `baseURL` that starts a silent single sign-on bounce through a kept provider is refused. The by-hand ask cannot tell that bounce from a plain login wall, so for a kept provider the message names both cures: sign in again, or `--base-url` a page of the app that does not redirect there; it never asks for an `--origin` that is already given), a chain that reaches a logout or delete path is not confirmed (`baseURL redirects to a logout or delete path, which a check with a saved sign-in never requests`; the state file is kept if one is there, exit 3 when none is), and a chain that cannot be followed to its end (more than 5 redirects, a timeout, a network error) is `did not load`. A `baseURL` that is itself a path on that list is asked, as the person chose it. Then `baseURL` is opened with the new state in the CLI's own browser. The sign-in counts as refused when that lands on a login page or on another origin, or when the page answers 401 or 403, and then nothing is saved. A state that the browser cannot load at all is not saved, and neither is one whose check browser was closed or crashed before the check finished (a file there or not). Only an answer below 400 passes, and so does a visit that gets no response object from the browser. The login page is told by `loginPaths` (and a redirect to another origin): a login page of the same origin at a path that `loginPaths` does not name (`/session/new`), or a single-page app that shows its login form at `baseURL` with a 200, passes the check, and a copied state that does not sign in would then replace a working file. Add such a path to `loginPaths`.
- Only a sign-in that passed this check replaces an existing state file. When the check could not decide (the page did not load or answered with another status of 400 or more, or that browser did not start), an existing file is left as it was and the command exits 1; delete the file. A login-path `baseURL` with a file there is known from the start: both commands say so and exit 2 before Chrome is asked (`from-chrome`) or the window opens (`login`); pass `--base-url` with a page behind the sign-in, or delete the file. With no file there, the state is saved (the person asked for a save, and the read came from their own Chrome), the `warning:` line says `the sign-in ... was NOT confirmed`, and the command exits 3, not 0, so a script or an agent does not take it for a checked sign-in. A `baseURL` that is itself a login path is not visited at all: it saves with its own `warning:` line and exits 0.
- After a passed check, the file holds the session as the check's browser had it after the visit, cut to the kept origins. A site that rotates its session on every visit has by then spent the token your own browser holds, so `from-chrome` may sign your Chrome out there; for such a site use `login`. The visit is not the only time the session is presented: the by-hand ask of `baseURL` before the browser loads it (a HEAD, then a GET if the HEAD fails) sends the same session once from a request context of its own and throws away the cookies it is answered with. A site that rotates the session on every request, or revokes a whole session family when a token is presented twice, may therefore answer the browser's own request with a spent token: the check then ends on the login page and refuses the copy, or, with reuse detection, the session in your real Chrome is signed out. This was not measured on such a site (D354); the same may hold for a `run` page or flow pass with a saved sign-in. Use a test account, and `login` for such a site.
- `login` opens a Chromium window on `baseURL` with a fresh profile. Sign in, then close the window; it waits 15 minutes. IndexedDB is saved too. It needs a display: with `CI` set, or on Linux with neither `DISPLAY` nor `WAYLAND_DISPLAY`, it exits 2, and so it does with `SMOKEJUMPER_BROWSER_WS` set.
- For `auth`, `DEBUG`, `DEBUG_FILE` and `PWDEBUG` are cleared before the browser driver loads: with them set it would log every cookie it reads, or open its inspector on your session. With `NODE_DEBUG` set, `auth` exits 2: Node itself may then print parts of what it reads from a socket, and it reads that variable when it starts, so the CLI cannot clear it.
- stdout gets one line when the state was saved. Everything else goes to stderr:

```text
saved auth state "user" to .auth/user.json: 3 cookies, 1 origin with localStorage (kept origins: https://app.example.com)
```

Exit 1, nothing saved, and an existing state file is left as it was:

- `Chrome is not open for this, or remote debugging is off: ...`: nothing listens at the address, or, without `--endpoint`, Chrome left no `DevToolsActivePort` (said as `DevToolsActivePort was not found. If a browser with remote debugging listens on port 9222, ask the user, then run again with --default-port ...` before it), which says nothing of whether Chrome is running. On Node 22 a file left by a closed Chrome may be reported as `Chrome did not allow the connection` instead (not checked).
- `DevToolsActivePort could not be read. ... Reason: this program may not read Chrome's DevToolsActivePort (...)`: pass `--default-port` after the user's yes. Without the flag the message names no typed `--endpoint` route to port 9222, which would skip that yes.
- `Chrome did not allow the connection; nothing saved`, then `no answer from Chrome: look for the Allow dialog in a Chrome window, then run this again`: you chose Deny, the dialog went unanswered, or something else listens on that port.
- `Chrome took too long to answer`, `Chrome did not open a tab for the page`, `Chrome could not be read`, `the page did not open in Chrome`, `the endpoint did not give a Chrome address on this computer`, `the endpoint named a Chrome on another port than the one asked`, `the sign-in is too large to save` (see the limits under `--endpoint`).
- `no cookies or localStorage for <origins> in Chrome: sign in there, then run this again` (from `login`: `... when the window closed: sign in before you close it`).
- `not signed in to <origin>: ... it still goes to its login page`, `... it goes to <landed>, likely a sign-in there. If the user confirms that host is part of their sign-in, add --origin <landed>` (the origin only, never a path or query; when `<landed>` is already kept by a `--origin`, nothing is asked to be added: for a chain the by-hand ask stopped at, `... it goes to <landed>, which --origin already keeps: the session is missing or expired, or the app signs in through it by a redirect the check never follows. Sign in to <origin> in Chrome, then run this again. If that changes nothing, give --base-url a page of the app that does not redirect there` (`from-chrome`; `login` says `Sign in before you close the window, then run this again`), and for a page the check browser itself ended on there, `... it goes to <landed>, which --origin already keeps: the session is missing or expired. Sign in to <origin> in Chrome, then run this again`, with no `--base-url`), `... the app answers at <landed>, not at <origin>: set baseURL to <landed>` (the same site under `www.` or another scheme; after a move from `https` to `http` it says `over plain http: check the address` and names no `baseURL`), or `... it answers 401 or 403`.
- `could not confirm the sign-in for <origin> (<why>), so <file> was left as it was: ...`: there was a state file and the check did not pass. When `baseURL` is a login path the check is never run, so this same sentence ends the command with exit 2 before Chrome is asked or the window opens, not exit 1.
- `the check of <origin> left no sign-in for <origins>`: the visit cleared the sign-in.
- `could not check the sign-in for <origin>: the browser for the check did not accept the saved state`, or `... the browser for the check was closed before it finished`.
- `login` only: `the page did not open`, `the window was not closed within 15 minutes`, `the browser was closed before the sign-in could be read`, `the sign-in window could not be read`.

Security: the state file is a credential. It is written with mode 0600, and a folder the command has to create for it (`.auth/`) gets mode 0700; both restrict nothing on Windows: keep the project folder itself private there. The command asks git (`git check-ignore`) whether the file is ignored, with the repository's `core.fsmonitor` switched off and any `GIT_CONFIG*` variable of the environment left out, so a global ignore file that only `GIT_CONFIG_GLOBAL` names is not seen and the warning may then name a file that is in fact ignored. The `.auth/` folder that `init` names is git-ignored; when you save inside a git work tree that would pick the file up, or a temporary file a killed run can leave beside it, the command warns and names the two lines for `.gitignore`. `login` sends the `http.headers` of the config like a run does, so an app that redirects to an identity provider passes them to it (the [known limit](config.md#http)). While Chrome's remote debugging is on, any program on your computer can ask for the Allow dialog, so turn it off afterwards. A session bound to the device, and a sign-in kept only in IndexedDB, need `login`. Use a test account where one exists.

- Exit 0 when the state was saved and checked, or saved with no check because `baseURL` is a login path (a `warning:` line says so); 3 when it was saved and the check could not confirm it (the page did not load, answered 400 or more, the check browser did not start or its state could not be read back; the warning says `NOT confirmed`); 1 when nothing was saved; 2 for an unknown name, a bad `--origin`, `--base-url` or `--endpoint`, `SMOKEJUMPER_BROWSER_WS` set, a login-path `baseURL` with a state file there, `DEBUG`, `DEBUG_FILE` or `PWDEBUG` still set, `NODE_DEBUG` set, no config, no display, a browser window that cannot open, or an unknown flag.

## crawl

```text
Usage: smokejumper crawl [options] <url>

crawl a site (same origin) and run the code checks; no specs needed

Arguments:
  url                start URL

Options:
  --max-pages <n>    stop after this many pages (default 50)
  --viewports <w,w>  viewport widths, comma-separated (default 375,768,1440)
  --dev-server       the target is a dev server: duplicate requests do not gate,
                     the perf audits that measure the build are skipped, and the
                     security check does not ask for a CSP or HSTS, a slow page
                     or request only warns
  --lighthouse       run Lighthouse on each route after the checks; needs the
                     lighthouse package; never gates
  --json             print report.json on stdout
  --project          use the project's specs, auth and baseline even when the
                     URL is not the config baseURL
  --auth <name>      use this saved sign-in (a key of the config's auth) for
                     every page
  --run-id <name>    file this run under <runsDir>/<name>/, a named group of
                     runs (also SMOKEJUMPER_RUN_ID)
  -h, --help         display help for command
```

Crawls from `<url>` and runs every check on each page it finds, at each viewport. No specs are needed. The origin of `<url>` becomes the base URL; the config's `baseURL` is not used.

- **Anonymous when foreign.** When a config exists and the origin of `<url>` is not the origin of its `baseURL`, stderr says `crawl: <origin> is not this project's baseURL; running anonymously` and the crawl ignores the project's specs, `auth` (no setup script is imported and no saved state is read or written) and baseline. The same sentence is added to `warnings` in `report.json` (and so to the PR comment's Warnings table and `--json`), so a PASS or FAIL is not read as the project's own. `SMOKEJUMPER_HEADERS` is the exception: it applies to any crawl, so do not export it when you crawl a site that must not see the token (see [config.md](config.md#http)). `--project` opts back in: they apply, with the origin of `<url>` as the base URL. Origins are compared exactly, so `localhost` and `127.0.0.1` differ. Without a config there is nothing to ignore.

- **Start.** `<url>` must be `http://` or `https://`. It is fetched first (10 s timeout); no answer exits 2. In the browser crawl, the start URL must answer below 400 with an HTML content type, or the crawl exits 2 (`cannot crawl <url>: status 404`). A start URL on an excluded path, one that redirects to another site, or one that redirects to an excluded path (`it lands on /logout, which is excluded`, D200) exits 2 too. A redirect to the same site with another scheme or a `www.` change moves the crawl origin there (warning `crawl origin moved to <origin>`); a chain of such moves (`http://a.com` to `https://a.com` to `https://www.a.com`) is followed, one warning per move, up to 3 moves, and a fourth exits 2 (`it changes origin more than 3 times`). A move from `https` to `http` is followed too, with a warning, and the crawl reads that origin without `http.headers` or `http.credentials` (D198); a crawl that is signed in (`--auth`, `crawl.auth`, or a spec's `auth` covering the start path) exits 2 at such a move instead (`it redirects to <origin>, over plain http, and a saved sign-in is not sent after a downgrade from https to http`), before the hop is requested, because the cookies without `Secure` would go in clear text (D323). After a move, a link written with an origin the crawl moved from (`https://example.com/pricing` on `https://www.example.com`) is followed on the current origin; a link to any other origin is skipped (D199). A start URL that the app sends to a login path is a gating `page` finding, not a crawl of the login page.
- **Discovery.** Breadth-first rounds. Links are read from the widest viewport's pass of each page: `a[href]`, http or https, same origin, hash removed, not excluded. A link is followed when its status (HEAD, then GET) is below 400 and its content type contains `html`. A redirect is followed to its final URL when that is on the same origin (a page reached twice counts once); a redirect to another origin is a warning and is not visited, and so is a redirect to an excluded path (`link <url> redirects to the excluded path <path>; not visited`, D200). A link with no spec that is redirected to a login path is crawled as the login page, with the warning `<path> was redirected to the login page (<landed path>); the crawl checked the login page, not the page behind it` (D201). URLs are normalised (hash dropped; query and trailing slash kept, because some servers serve `/dir/` and answer 404 for `/dir`) and each round's new URLs are visited in sorted order, so the same site gives the same pages.
- **Limits.** At most `--max-pages` distinct URLs (default `crawl.maxPages`, 50); when more were found, a warning and one stderr line (not with `--quiet`) say how many: `page limit reached: checked <maxPages> pages and found at least <moreFound> more; raise it with --max-pages <n> (up to 1000)`. `moreFound` counts distinct URLs, once each however many pages link to them, and is "at least": the pages those URLs link to were never read. A link left out by an exclude or the logout and delete paths is not counted. The CLI only reports; it never asks to raise the limit, and `report.json` has it as `run.crawl: { maxPages, moreFound }`. Paths matching `**/logout*`, `**/log-out*`, `**/signout*`, `**/sign-out*` or `crawl.exclude` are never visited, in any letter case (`/Logout` matches `**/logout*`), and a link left out this way is named in one warning, `excluded: N path(s) matched an exclude glob and were not visited: <first 10>`. A crawl with a saved sign-in or `http` access also skips every logout or delete path ([Signed-in safety](#signed-in-safety)). The crawl never clicks, types or submits.
- **Specs.** With a config and a URL on the config's origin (or with `--project`), the crawl reads the specs. A crawled path takes the route of the spec whose `route` equals it, else of the first spec whose pattern matches it, else the path itself; a matching spec also brings its suppressions, sign-in state and draft status. Invalid specs are skipped with a warning.
- **Without a config,** the defaults apply: viewports 375, 768 and 1440, runs in `.smokejumper/runs/` and the baseline read from `smokejumper/baseline.json`, both relative to the working directory.
- `--viewports 375,1440` sets the widths for this crawl: integers from 200 to 4000.
- `--dev-server` marks the target as a development server: duplicate requests are reported but do not gate, and the six `perf` audits that measure the build (`uncompressed-text`, `no-cache-static`, `large-js`, `unused-js`, `render-blocking`, `heavy-page`) are skipped, a budget never gates ([checks.md](checks.md#perf)), `slow-load` and `slow-request` only warn however long the page or request takes, and the `security` check does not ask for a CSP or HSTS ([checks.md](checks.md#security)).
- `--lighthouse` (or `lighthouse.enabled` in the config) runs Lighthouse on each page of the crawl after the checks, on the browser the crawl used; see [checks.md](checks.md#lighthouse-opt-in) for what it needs, what it writes and every case where it is skipped. It never gates. A crawl signed in with `--auth` or `crawl.auth` is not measured: each route gets `lighthouse: skipped <route>: its page is signed in, ...`, as a route that a spec signs in does.
- **Signed in (D322).** `--auth <name>` (or `crawl.auth` in the config; the flag wins) crawls every page with that saved sign-in, a key of the config's `auth`, so the pages behind a login are checked instead of the login page. stderr says `crawling signed in as "<name>"` and `report.json` has `run.crawlAuth: "<name>"`. A page that a spec with its own `auth` covers is requested with that spec's sign-in; the crawl's is used for every other page. An unknown name exits 2 and lists the accepted ones (`--auth "x": unknown auth; accepted: user, admin`, or `no auth is configured`). A saved sign-in goes only to its own site: a URL on another origin than the config's `baseURL` is refused with `--auth` (exit 2, `--auth is refused: <origin> is not the origin of baseURL (<origin>), and a saved sign-in is only sent to its own site; pass --project if this URL is the project's own app`, before the state file is read), and runs anonymously when the config's `crawl.auth` is all that asks for it (the anonymous notice then ends ` (crawl.auth "<name>" is not used)`). With `--project` the crawl is not foreign and the sign-in applies, as a spec's `auth` does. A state file usually holds no cookie for another host: `prepareCrawl` reads the cookie domains of the file (and the origins of its `localStorage`; never a value), and when none reaches the start host stderr says `crawl: the saved sign-in "<name>" has no cookies for <origin>; pages there are requested without it` and the pages are requested without it (no `run.crawlAuth`). A state file that does not exist yet or is not JSON is not checked there; the run fails later as a spec's missing state file does. `baseline --crawl` honours `crawl.auth` through the same plan and has no `--auth` flag. A crawl that is signed in follows the [signed-in safety](#signed-in-safety) list. Limits: the app can log the session out or rotate it mid-crawl (the pages after that are sent to the login page and gate as `redirected-to-login`); the trace files hold the session cookie, so use a test account; a page that changes its own address after it loaded is not a finding in a signed-in crawl (a single-page app's client redirect), only a spec's `auth` turns on `redirected-elsewhere`.
- `--json` prints `report.json` on stdout. The verdict line, up to 10 gating findings and the report path go to stderr either way.
- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files the run under `<runsDir>/<name>/<id>/`, so the runs of one task stay together (see [The run directory](#the-run-directory)). The name matches `/^[a-z0-9][a-z0-9._-]{0,63}$/` and is not `latest`, `latest.txt`, `.`, `..` or the shape of a run id (`20261213-101500-a1b2`, or with a computer name `20261213-101500-dev-mbp-a1b2`); anything else exits 2 with that rule.

## impact

```text
Usage: smokejumper impact [options]

print the specs a git diff affects and why (no browser, never fails a change)

Options:
  --base <ref>       git ref the change is compared with, such as origin/main
  --head <ref>       git ref with the change (default: HEAD plus the working
                     tree)
  --no-working-tree  leave out staged, unstaged and untracked changes (the
                     default with --head)
  --json             print the result as JSON
  -h, --help         display help for command
```

Maps a git diff to the specs it affects, prints the result and exits 0 whatever it finds; it never starts a browser. When unsure it escalates to every spec, and a git failure (an unknown base, a shallow clone) is an escalation, not an error. The rules are in [impact.md](impact.md).

- `--base <ref>` (required): the ref the change is compared with, such as `origin/main`. The diff is `<base>...<head>`, which starts from their merge base.
- `--head <ref>`: the ref with the change (default `HEAD`). With `--head` set to anything but `HEAD`, uncommitted changes are left out.
- Without `--head` (or with `--head HEAD`), staged, unstaged and untracked files count as changed; `--no-working-tree` leaves them out.
- **Needs a full clone.** `impact` and `run --changed` never fetch a missing object from a remote (D346 (11)). In CI use `actions/checkout` with `fetch-depth: 0` and without a `filter`. In a blobless or treeless clone (`filter: blob:none`, `--filter=tree:0`) a diff that needs a missing object fails as a git error, and a git error is an escalation: every spec is affected, and the escalation line says so. A shallow clone that lacks the merge base escalates the same way.
- **Files a git filter covers.** The git of `impact` and `run --changed` runs no filter of any git config, yours included (see [Outputs](#outputs)), so it reads a file a filter covers raw. A git-lfs file (its `.gitattributes` says `filter=lfs`, as `git lfs track` writes) that reads modified in the work tree only cannot be compared with what git stored: it is left out of the change set, and the warnings say so in one entry: `impact` lists `2 files use git-lfs (filter=lfs) and were not compared; only a staged or committed edit of such a file is compared` under its warnings (`impact --json` in `warnings`), and `run --changed` prints the same text with `; run without --changed to test every spec` at the end, as a `warning:` line. With `actions/checkout` and `lfs: true` the files of a fresh checkout read that way, so `--changed` selects what the rest of the diff affects and warns, instead of escalating to every spec. A real edit of such a file is left out too while it is only in the work tree; staged or committed, it is compared: the index and the committed range hold stored blobs and need no filter. A file of any other filter that reads modified is a change, so a filter a repository names can only widen the selection, never hide an edit; a repository that writes `filter=lfs` on files that are not git-lfs files can still take their work-tree edits out, and the warning counts them.
- **Needs git 2.24 or later** (`--end-of-options`, which keeps a ref that starts with `-` from being read as an option). Only git 2.54.0 was run.
- A submodule counts by the commit it is at: a bump you have staged, or a submodule checked out at another commit than the repository records, is a changed file named after the submodule's path; an edit inside the submodule's own folder is not (git is not asked to look inside it).
- `--json` prints `{ affected, reason, escalated, escalations, changedFiles, ignoredFiles, newRoutes, warnings }` on stdout (see [impact.md](impact.md#output); the JSON does not name the framework); without it, a table whose second line, `framework: <name>`, names the impact adapter that decided:

```text
impact of main...HEAD (working tree included)
framework: nextjs-app
changed: 2 files, 0 ignored
affected: 1 spec
  products  lib/x.ts
new routes without a spec: 1
  /
```

- Needs a config (for `framework`, `specsDir`, `cache.dir` and `impact`) and valid specs: a missing config, an invalid spec, a missing `--base` or an empty `--head` exits 2.

## routes

```text
Usage: smokejumper routes [options]

list every route the CLI can find, with its sources and the spec that covers it

Options:
  --json            print the result as JSON
  --crawl           also crawl from the base URL for linked pages (starts the
                    browser)
  --base-url <url>  with --crawl: override baseURL from the config
  -h, --help        display help for command
```

Lists the routes of the app, merged from three sources, and the spec that covers each. It lists and never gates: exit 0 whatever it finds. Without `--crawl` it starts no browser and makes no request.

- Sources, in each row: `adapter` (a page file the framework adapter maps to a route, as `impact` does), `crawl` (a page the crawl reached) and `spec` (a spec whose `route` is this row, or whose pattern covers it). A spec for a route nothing else found is a row of its own, with `spec` as its only source.
- `--crawl` checks that the base URL answers (a failure exits 2, `cannot reach <url>`), starts the one browser and runs the crawl of `plan --all` from the base URL: the same pages, the same excludes and `crawl.maxPages`. A page it cannot read is a `warning: skipped <path>: <why>` line on stderr. A page that nothing links to is not found, so a crawl does not replace the adapter or a route list. A crawled path is redacted like a finding: `/cart;jsessionid=abc` is listed as `/cart;jsessionid=REDACTED`. Do not copy such a row into a routes file; write the real path as `<route>=<path>`. `--base-url <url>` overrides the config's `baseURL` for the crawl and needs `--crawl` (exit 2 otherwise); it must be an http(s) URL.
- `--json` prints the listing on stdout and nothing else:

```json
{
  "framework": "nextjs-app",
  "adapterCoverage": "full",
  "routes": [
    { "route": "/", "sources": ["adapter"], "specId": null, "dynamic": false },
    { "route": "/about", "sources": ["adapter", "spec"], "specId": "about", "dynamic": false },
    { "route": "/products/[id]", "sources": ["adapter"], "specId": null, "dynamic": true }
  ],
  "warnings": []
}
```

  `specId` is the id of the first spec (in id order) that covers the route, or `null`. `dynamic` is true for a route with a `[param]` segment. A route under a base path (`basePath` in `next.config`, `base` in the Astro config) is listed with it.
- `adapterCoverage` says how much of the app the adapter listed: `full` (every page file is mapped), `partial` (some pages or the base path could not be read: Pages Router files, a `basePath` that is not a string literal; a warning says which) and `none` (the adapter cannot map pages: `vite` and `generic`).
- Without `--json`, the first stdout line is `routes: <n> (<m> without a spec); framework <framework>; adapter coverage <coverage>`, then one aligned row per route: the route, its sources joined with `, `, the spec id or `(no spec)`, and `dynamic` when it is. Warnings go to stderr as `warning: <text>`.

```text
routes: 3 (2 without a spec); framework nextjs-app; adapter coverage full
  /               adapter        (no spec)
  /about          adapter, spec  about
  /products/[id]  adapter        (no spec)  dynamic
```

- When `adapterCoverage` is `none`, the last stdout line is `the <framework> adapter cannot list routes: read the router source and pass the routes to plan --pack --routes-file <file>`. An agent does that: it reads the router (route files, the router config) and writes one route per line, `<route>=<path>` for a dynamic one, then runs `plan --pack --routes-file <file>` (see [plan](#plan)). `--crawl` finds the linked pages without reading the source and is a fallback, not a substitute.
- Needs a config and valid specs: a missing config, an invalid spec (listed, as `impact` lists it), `--base-url` without `--crawl` or a `--base-url` that is not an http(s) URL exits 2.

## run

```text
Usage: smokejumper run [options]

run code checks, flows and the advisory judge for the specs in the config

Options:
  --spec <glob>     only specs whose id or file matches this glob
  --tag <tag>       only specs that carry this tag (repeat it for more: a spec
                    with any of them runs; with --spec, a spec must match both)
  --base-url <url>  override baseURL from the config
  --dev-server      the target is a dev server: duplicate requests do not gate,
                    the perf audits that measure the build are skipped, and the
                    security check does not ask for a CSP or HSTS, a slow page
                    or request only warns
  --lighthouse      run Lighthouse on each route after the checks; needs the
                    lighthouse package; never gates
  --json            print report.json on stdout
  --no-model        never call the model: flows replay from the cache and rules
                    only, and the judge is skipped
  --no-judge        skip the advisory judge
  --changed         run only the specs the git diff affects (needs --base)
  --base <ref>      with --changed: the git ref the change is compared with
  --head <ref>      with --changed: the git ref with the change (default: HEAD
                    plus the working tree)
  --allow-empty     with --changed and --spec or --tag: exit 0, not 2, when they
                    leave out every affected spec
  --run-id <name>   file this run under <runsDir>/<name>/, a named group of runs
                    (also SMOKEJUMPER_RUN_ID)
  -h, --help        display help for command
```

Runs the checks for the specs: each spec's `url` (or its `route`) at each of its viewports, against the config's `baseURL`.

- Needs a config. Every spec in `specsDir` is parsed first: any invalid spec exits 2 with the list of errors, and suppressions without a reason print warnings. No spec at all exits 2, except for `--changed` (below).
- `--spec <glob>` keeps the specs whose id (`checkout`) or file path (`smokejumper/specs/checkout.md`, relative to the config's directory) matches the glob, for example `--spec checkout` or `--spec 'checkout*'`. A glob that matches nothing exits 2 and lists the spec ids.
- `--tag <tag>` (repeatable, D334) keeps the specs that carry the tag in their `tags` ([specs.md](specs.md#tags)); with several `--tag`, a spec that carries any of them runs. With `--spec`, a spec must match both (`--spec checkout --tag payments`). A value that is not a tag exits 2 (`--tag "Checkout": a tag is lowercase letters, digits and "-", at most 32 characters`), and so does a tag that no spec of the project carries, with the tags in use (`--tag "nope" matches no spec. Tags in use: admin, checkout, payments`; `Tags in use: (no spec has tags)` when none has): a typo must not pass as an empty run. Each flag is checked against all specs; when `--spec` and `--tag` each match a spec and together none, it exits 2 with `--spec "a" and --tag "admin" select no spec together`. `crawl` has no `--tag`: a crawl has no specs.
- `--base-url <url>` replaces `baseURL` for this run (an `http://` or `https://` URL; trailing slashes are dropped).
- A spec whose `auth` is not a key of the config's `auth` exits 2.
- `--dev-server`: duplicate requests are reported but do not gate, the `perf` audits that measure the build are skipped, and `slow-load` and `slow-request` only warn, however long the page or request takes ([checks.md](checks.md#perf)), and the `security` check does not ask for a CSP or HSTS ([checks.md](checks.md#security)).
- `--lighthouse` (or `lighthouse.enabled` in the config) runs Lighthouse on each route after the checks, on the browser the run used; see [checks.md](checks.md#lighthouse-opt-in) for what it needs, what it writes and every case where it is skipped. It never gates. If the `lighthouse` package is not installed the run exits 2 before any browser starts, with the install line.
- `--json` prints `report.json` on stdout; the verdict line goes to stderr either way.
- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files the run under `<runsDir>/<name>/<id>/`, and the report's `run.runName` is the name (see [The run directory](#the-run-directory)). The name matches `/^[a-z0-9][a-z0-9._-]{0,63}$/` and is not `latest`, `latest.txt`, `.`, `..` or the shape of a run id (either shape, see [The run directory](#the-run-directory)); anything else exits 2 with that rule, before the config is read.
- The baseline file (`baseline.file`) is read when it exists: known findings are `baseline` and never gate.
- `--changed --base <ref> [--head <ref>]` runs only the specs `smokejumper impact` selects. With none affected it makes no browser run, prints `no specs affected by <base>...<head>` and exits 0; the report still carries `impact` and `newRoutes`. `--base`, `--head` or `--allow-empty` without `--changed` exits 2, and so does `--allow-empty` with `--changed` but without `--spec` or `--tag` (`error: --allow-empty only applies together with --spec or --tag`). `--changed` needs a full clone, like `impact` ([see above](#impact)): in a blobless or treeless clone it escalates to every spec. A git-lfs file (`filter=lfs`) that reads modified in the work tree only is left out of the change set, with one warning line; a file of any other filter is a change ([see above](#impact)).
- With `--changed`, stderr says what was decided before anything runs (not with `--quiet`): `impact: 1 of 3 specs affected (cart); framework nextjs-app` (the framework is the impact adapter that decided), then one `impact: escalation <rule> <file>: <detail>` line for each escalation (no file for a `git-error`), then one `warning: ...` line for each impact warning. The impact warnings are also in the report's `warnings`, after the run's own, so the PR comment shows them. Impact reads `runsDir` from the config and never counts the files under it as changes.
- `--changed` in a project with no spec yet (a fresh `init`): when the diff adds no new route either, stderr says `warning: no specs found in <specsDir> (the folder does not exist | the folder has no spec file): nothing was tested. ...` and a last line `smokejumper PASS (exit 0) with a warning: nothing was tested, because there is no spec in <specsDir>` (also with `--quiet`), no browser starts, no run directory or report is written and the exit code is 0, so the first pull request does not fail (D159, D180). A misnamed `specsDir` gives the same output, which is why the warning names the folder it looked in. A diff that adds a route without a spec takes the usual path: no spec runs, the route gets a draft, and the exit code is 0. Without `--changed`, no spec still exits 2. With `--json`, a run that has no report to print (no spec in the specs folder, or `--allow-empty`) writes nothing to stdout and exits 0; check the exit code and read stderr.
- `--changed` with `--spec` or `--tag`: the selection is cut to the specs the diff affects. When the diff affects specs but `--spec` or `--tag` leaves every one of them out, nothing would run. It prints `impact: 2 specs affected, none selected by --spec <glob>` (`--tag <tag>` for a tag, both when both are given) and an `error:` line, makes no browser run and exits 2. `--allow-empty` makes that case exit 0 (the line is printed unless `--quiet`; no report is written). With no spec affected at all, `--spec` and `--tag` change nothing: the usual `no specs affected` exit 0.
- Flows run in a fresh context at the spec's widest viewport after the page passes, listener checks only; the advisory judge runs after them (one call per spec with invariants). A failed flow of an approved spec is a gating finding with source `flow`. See [ai.md](ai.md).
- `--no-model` builds no provider and contacts nothing; `--no-judge` or `model.judge: off` skips only the judge. Without a key (and a non-loopback `model.baseURL`) there is no model and the report warns `no model: <KEY> is not set, so the CLI calls no model: flows replay from the action cache, and spec rules that need judgment are left to your coding agent`; a spec with `invariants` then gets a `judgeInputs` entry (a screenshot and a page text file) that `review --judge-only` turns into a pack for your coding agent's model (D236, [review.md](review.md#judging-invariants-with-your-agent-no-api-key)). `--no-judge` and `model.judge: off` save nothing.
- Exit 3 when nothing gates and the run did not complete: page passes were skipped for the time budget (`budget.maxMinutes`), flow steps or judgments were skipped for the model budget (`budget.maxUsdPerRun`), a check threw on a page or its page stopped answering (`pages[].incomplete`), or a flow of an approved spec had no model or cached action (see Exit codes). A `CacheError` (an unreadable action cache) exits 2.
- With `--changed`, each new route with a concrete path gets a draft spec in `<run dir>/drafts/` (model-written when a model is available and the budget allows, else a skeleton); see [impact.md](impact.md). Drafts are listed in the report and `summary.md` and never gate. A draft has no flow: the flows a model drafted are a proposal in `spec-proposals.json` of the run folder, against the draft as written, and each is named in a report warning (`drafts/<file>: the flows the model drafted are a proposal ...`). Copy the draft into the specs folder under the same file name, then `smokejumper spec proposals <run>` lists the flows as pending and `spec accept` writes them after your yes (D372). A later `review --ingest` of the same run keeps those flow proposals: it adds its own to the file, each of the older ones keeps the stamp of the command that wrote it (a `stamp` on the proposal, which `spec accept` writes into the spec as `reviewed`) and its digest, and a review proposal for a spec that already has one of another command replaces it, with a `warning:` line. The file holds at most 200 proposals, so a review proposal that does not fit is left out and named. (`plan --ingest` of a refresh pack writes the run folder of its pack, not this one.)

### Signed-in safety

A run that carries credentials never requests a logout or delete path (D304). This holds for every pass and probe of `run`, `crawl` and `baseline`: a saved sign-in (`auth`, a spec with `auth:`), or `http.headers` or `http.credentials` sent to the page's origin. A run with no sign-in and no `http` access keeps its 0.2 behaviour. **This changes 0.2 for a run that only sends `http.headers`** (a preview-bypass header, a bearer token): it now skips paths it used to request.

- **The list.** `logout`, `logoff`, `signout`, `signoff`, `delete`, `destroy`, `deactivate`, `unsubscribe`.
- **The rule.** Split the path on `/`. Decode each segment (a segment that does not decode is used as written), lower-case it and remove every `-` and `_`. The path is skipped when any segment **starts with** a list word. So `/users/sign_out`, `/Account/LogOff`, `/account/delete`, `/users/5/delete`, `/logout.php`, `/Delete-Account`, `/sessions/destroy` and `/Log%4Fut` are skipped. `/blog/how-to-delete-x`, `/undelete`, `/products/signpost` and `/settings` are not. A page named `/deleted-items` is skipped too: that is the safe side, and the report names it.
- **Where it applies.** The link probe (the first URL and every same-origin redirect hop, before the request is sent), crawl admission (a start URL that redirects into such a path exits 2), the links a page pass collects, the broken-links check (such a link is not probed and never reported as broken), and the pass's own browser requests: a request whose path is on the list, to the page's origin or to any other origin that a cookie of the saved sign-in reaches (another port, a subdomain of a `Domain` cookie), is answered with an empty `204` and not sent (a framework prefetch of a sign-out link, a script that navigates there). A spec's own `route` is never stopped in `run`: the author chose that page; a URL that a crawl found is. A crawl also checks the path a redirect lands on, with the spec of that path: a link that an anonymous page sends to a path a spec with `auth` covers is not visited when it is on the list, and a start URL that lands there exits 2. When that landing's sign-in differs from the one its link was asked with, the landing is asked again with its own, so a signed-in redirect into such a path (`/account/settings` sending the session on to `/account/logout`) is stopped before the page is visited. In a crawl, a probe that carries the session (`crawl.auth`, a spec's `auth`, or `http.headers` and `http.credentials` on the crawl's origin) also stops before a hop that an exclude glob names, the first probe of a link included, so the session is never sent to an excluded landing or to an excluded hop in the middle of a redirect chain: the link is not visited, it is named in the `excluded:` warning and in one line (`link <url> redirects to the excluded path <path>; not visited`), and a start URL exits 2. A probe with no credentials keeps its 0.2 requests. The answer to that second request is read in full: one that cannot finish (more than 5 redirects, a timeout, a network error), leaves the origin, or ends on any URL other than the landing (the login page, another path, another query) admits nothing, because the page pass would follow the same chain with the landing's session. The link is not visited and is named in one line (`link <url> not visited: asked with its own sign-in, <path> redirects to ...`) and on no path list: the landing was asked with the session, so it is neither a path the run did not request (the safety list) nor an excluded one; the warning is the report of it. A start URL exits 2 with a message that names paths and origins only, masked. `plan` and `routes` (the crawl, `plan <route>`, `--pack`) and the draft visit of `run --changed` send the same `http` options, so with `http.headers` or `http.credentials` they never visit such a path either: a link is named in a `warning: skipped ...` line, a typed route or a start path is refused (exit 2), a new route gets `no draft for <route>: ...`, and the page's own requests are held as above. These visits also ask the page by hand first, hop by hop, with the link probe, so a page that the server redirects into such a path (`/bye` to `/logout`) is not loaded: it is skipped, refused or not drafted with `it redirects to a logout or delete path (<path>), ...`, and costs one extra request per page when `http` is sent. A redirect into a path that an exclude glob names is stopped the same way, at the hop that matches (a hop in the middle of a chain or the landing), and the page is not loaded: `redirected to the excluded path <path>`. A page whose chain the probe cannot follow to its end (more than 5 redirects, a timeout or a network error) is not loaded either, and one whose first redirect leaves the origin is refused as `redirected to another origin (<origin>)`: the browser re-applies `http.headers` on every later hop, so such a chain could come back into a logout path through a hop nobody sees. The first says `its redirect chain could not be followed to its end, and a run that sends http.headers or http.credentials never loads a page it cannot see the end of`. A `run` pass that carries a saved sign-in or `http` access asks its own page by hand first in the same way: the page pass of every spec page, and the flow pass, whose start page is the page its flows begin on (a page a crawl found was asked at admission with the same credentials and is not asked again). A chain that reaches a logout or delete path is not loaded; the pass gates with a `page` finding `unreachable` (`Page did not load: it redirects to a logout or delete path (<path>), which a run that carries a saved sign-in, http.headers or http.credentials never requests`), the path is on the safety list, and the flows of that pass are `error` results. A chain that leaves the origin is a gating `redirected-offsite` finding, and nothing is requested at the other origin or at any hop after it. A chain that cannot be followed to its end is `unreachable` too. The page the pass was given (a spec's `route` or `url`) is never refused for its own path; a crawl has no such page. It costs one extra request per pass (a HEAD, then a GET if the HEAD fails). A spec page whose sign-in goes out to an identity provider and silently comes back is therefore `redirected-offsite` in a signed-in run now, where the browser used to follow it. The reachability check of `crawl` asks the origin's root, not a start URL on such a path, when `http.headers` or `http.credentials` are set. **Lighthouse is not run on a route that a spec signs in** (`lighthouse: skipped <route>: its page is signed in, ...`): its tab has no such guard. Signing in again after an expired session is not a link follower and is not changed.
- **What the report says.** One warning, `signed-in safety: N path(s) were not requested: <first 10>` (with ` and M more`), and `run.safety = { skippedPaths, more }` in `report.json` (paths only, sorted, at most 50). `pages[].skippedPaths` says which pass skipped which path. Each path is masked: a secret shape is redacted, a segment becomes `REDACTED` when it holds an email, a run of 16 or more letters and digits, or (with `-`, `_`, `.`, `~` and percent escapes taken out) 16 or more letters and digits that include a digit or both letter cases (a UUID, a base64url token), and the path is cut at 200 characters. A long word slug such as `how-to-delete-my-account-quickly` stays. See [report-schema.md](report-schema.md).
- **Exclude globs match in any letter case**, in every run: `**/logout*` matches `/Logout`. This widens what an anonymous crawl skips, so a crawl that did not visit a link because an exclude glob matched prints `excluded: N path(s) matched an exclude glob and were not visited: <first 10>` (with ` and M more`). A path the safety list skipped is in the safety warning only.

Limits:

- The list looks at the path, not at the method or the query: a logout behind `/session?end=1`, or behind a button, is not caught. A flow step of a signed-in run that clicks a link or button into such a path (`Click Sign out`) does not send the request. When the navigation starts while the click runs (a link, a button that sets `location`, a form post) the step fails at once: the step error names the masked path, and the step is not retried and not sent to the model. A navigation that starts only after the click returned (a script that navigates after an `await`, a timer, a `target=_blank` link, which opens a tab that no action watches) is stopped just the same, but the step that started it passes first: the flow then fails with the same error at the end of that step's settle, or at the next step: before it acts on the page by a cached action or a rule, after its element was found and before the action runs, before it is skipped for want of a model, and before it is sent to the model or its page is snapshotted; the same read ends an expectation, which a stop that lands while it polls fails, and the flow is not retried. A step that the stop fails is not written to the action cache (a cache entry that an earlier run made for that step is left as it was). Until the guard stops it, the next step can spend up to its element wait (5 s) on a page that is still the old one.
- A browser request that the server redirects into a logout or delete path is not stopped; the link probe does stop before such a hop, and the first load of a page that carries the session or `http` access (the start page of a `run` page pass or flow pass, `plan`, `routes`, the drafts of `run --changed`, and the sign-in check and preflight of `auth`) asks the page by hand first for the same reason. Loads that carry the session and are **not** asked by hand first (D354): the flow executor's own load of the start URL, which runs at the start of every flow (so flow 2 loads it again after flow 1 may have changed what the server answers) and on a retry; the judge's reload of the spec page after the flows; a flow's own `goto` step; and the page pass of a crawl page that has no spec (admission asked its link, and the page is not asked again, also when it is loaded once more with a refreshed sign-in). Only the logout or delete path of such a load itself is stopped, by the browser guard, not a hop in the middle of its redirect chain. An image, a script or a fetch that the page itself sends and the server redirects is still not asked by hand: only its own request to a logout or delete path is stopped, a hop of its redirect chain is not. A redirect that a page's script starts (a script moves the page to `/bye`, which the server sends to `/delete`) is not seen by that check: the request is sent, and `plan` and the drafts refuse the page afterwards by its final path.
- The guard looks at cookies, not at `localStorage` or a header a script adds: a bearer token that an app sends to its API on another host is not covered. A request of a service worker is routed like the page's (measured with Chromium on Playwright 1.64.1), so service workers are not blocked.
- A sign-in copied from Chrome is your real session. The app can log it out or rotate it, and trace files (`traces/*.zip`) hold the session cookie. Use a test account, and do not share a run directory.
- A signed-in pass turns the browser's HTTP cache off, so it never reads a resource from cache.

## plan

```text
Usage: smokejumper plan [options] [routes...]

draft a spec (status: draft) for each route that has none; never overwrites an
existing spec

Arguments:
  routes                a path such as /checkout, or a full URL on the base
                        origin; with --pack several, a dynamic one as
                        <route>=<path>; with --refresh, the routes whose specs
                        to refresh

Options:
  --all                 crawl from the base URL and draft every route without a
                        spec
  --base-url <url>      override baseURL from the config
  --no-model            never call the model: write skeleton specs
  --pack                write the evidence for an agent's own model to draft the
                        specs from (no model call here), instead of drafting
  --refresh             write the pages of the specs that exist (or of the
                        routes given) for an agent's own model to refresh them
                        from (no model call here)
  --ingest <file>       validate the drafts (or, for a --refresh pack, the spec
                        updates) an agent wrote for a pack and write them
  --routes-file <file>  with --pack: a file with one route per line
  --tag <tag>           with --refresh: only the specs that carry this tag
                        (repeat it for more: any of them)
  --run-id <name>       with --pack or --refresh: file the pack run under
                        <runsDir>/<name>/ (also SMOKEJUMPER_RUN_ID)
  --format <format>     write every draft as a .md file or as an entry of
                        specs.yaml (default: specs.yaml); a draft has no flow,
                        its flows are a proposal (choices: "md", "yaml")
  -h, --help            display help for command
```

Needs a config and a route or `--all` (not with `--ingest`). It visits each page, skips every route an existing spec covers, and writes each draft with `status: draft`. A draft is an entry of `<specsDir>/specs.yaml`, under an id made from the route (`/` is `index`, `/products/[id]` is `products-id`). `--format md` writes every draft as its own file, `<specsDir>/<id>.md`, `--format yaml` as an entry of `specs.yaml` (the default). No draft has a flow, on either path: every flow change is a proposal, and the flows the planner model drafted (and those of `plan --ingest`, see below) are a proposal in `spec-proposals.json` of the run folder that `plan` makes for `llm.jsonl` (one proposal per draft, `why: flows`, made against the draft as written; the file is not written for a draft with no flow). After the file is written `plan` prints `spec <id>: proposal (flows): ...; show it with: smokejumper spec proposals '<run>'` for each, and `spec accept` writes a flow into the draft after your yes (D372). A flow is a step a later run performs, and the model reads page text that may steer it. At most 200 proposals fit in the file; the flows of the drafts that do not are left out and named in a `warning:` line, and are not kept: `plan` skips a route that a draft covers, so delete that draft and plan its route again, or run `plan --refresh <route>` for it. The two kinds share one id space with the specs already in the folder (the stem of each `.md` file, the keys of each YAML file): a taken id gets `-2` (then `-3`, ...), and an existing spec is never changed. Where drafts are written, and what is kept when `specs.yaml` is appended to, is in [specs.md](specs.md#where-drafts-are-written). The line `plan` prints for a draft is the file for a `.md` draft and `<id> in <file>` for a YAML draft. With a model it uses the planner prompt (accessibility snapshot, links, screenshot); without one it writes a skeleton (purpose from the title, a `TODO` note, no flows). The YAML drafts of one run are written in one step: the file is replaced only if it is unchanged since `plan` read it. When `specs.yaml` changed in between, `plan` exits 2 with `<file> changed while ... nothing was written. Run the command again.`, and a `specs.yaml` that is not a mapping of spec id to spec exits 2 too, in both cases with no draft written, not even the `.md` ones. `--format` is not accepted with `--pack` (exit 2: a pack writes no spec; pass it to `--ingest`). A page is loaded as it is linked or typed, so a static host that serves `/about/` and answers 404 for `/about` is planned, and its draft has `route: /about/` (an existing spec for `/about` covers it, and when the app redirects `/about` to `/about/` the two links give one draft) (D229). With `--all`, a linked page that is not drafted is named on stderr, `warning: skipped <path>: <why>`, where `<why>` is `status <code>` (4xx or 5xx), the browser's error text (a timeout, `page.goto: net::ERR_...`, or `page.goto: Download is starting` for a PDF or an attachment, which is a download, not a page), `redirected to another origin (<origin>)` with the baseURL hint, `redirected outside the base path <path>`, or `redirected to the excluded path <path>` (a page that a redirect lands on an excluded path is never drafted); a JSON link or another file the browser shows inline gets none. A `?token=` or similar value in the path or the text is printed as `REDACTED`. When `baseURL` has a path (`https://host/app`), `--all` starts at `https://host/app/`, a route is read under it as a run reads it (`/about` and `/app/about` are both `https://host/app/about`), a page outside the path (a link to `/other`, or a redirect out) is not drafted, and a draft keeps the browser route (`route: /app/about/`) with `url: /about/`, so the run loads the page where it was drafted (D230). `crawl.exclude` globs match a link with or without its trailing slash, and they match the full path of the page, base path included: under `https://host/app` write `/app/admin` or `**/admin`, not `/admin` (D230). A route that matches an exclude (or the `--all` start path) is refused before it is visited, exit 2: `cannot plan <path>: it matches the exclude glob <glob> ...`. A typed `javascript:`, `mailto:` or other scheme is a URL on another origin, not a path. A page that sends the visitor to another origin (`http` to `https`, or to `www.`) is not planned, and `plan` follows no redirect to another origin (`crawl` does, D145): it exits 2 with `cannot plan <page>: redirected to another origin (<origin>); set baseURL in the config (or pass --base-url) to that origin and plan again`. See [ai.md](ai.md).

`--pack` and `--ingest` are the way to draft specs with the model of a coding agent (Claude Code, Codex) instead of the model of the config, so no API key is needed (D237). Neither makes a model call; `--pack` with `--no-model` is accepted and changes nothing.

- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) with `--pack` files the pack run under `<runsDir>/<name>/<id>/` (the pack is then `<runsDir>/<name>/<id>/plan/pack.md`). It needs `--pack` or `--refresh`: `--run-id` without either exits 2, because `plan` writes specs and only a pack or a refresh pack is a run. `SMOKEJUMPER_RUN_ID` without `--pack` is ignored, even when it is not a valid name. The name follows the rule of `run`.

- `plan --pack [routes...] [--routes-file <file>] [--all]` selects pages, skips routes and fails exactly as `plan` does (a route a spec covers is skipped; a page on another origin is refused). Instead of drafting it creates a run directory and writes `<run dir>/plan/pack.md` (the brief an agent follows with no other file: the job, the planner's rules for flows and invariants, the answer format and the ingest command), `pack.json` (the same evidence as data, `schemaVersion: 1`), `drafts.schema.json` (the JSON Schema of the answer) and, per route `<n>` (1, 2, ...), `<n>.png` (the screenshot of the first viewport) and `<n>.yml` (the page text, an accessibility snapshot, redacted like a finding: a `?token=` or user info is `REDACTED`). It prints the absolute path of `pack.md` on stdout (also with `--quiet`) and a summary line on stderr, `plan --pack: packed <n> routes, skipped <m> that already have a spec`. When every selected page already has a spec it writes no pack, prints `plan --pack: no route to pack, <n> pages already have a spec` on stderr and exits 0 with nothing on stdout. The page text and screenshots go to the agent's model, which is why the pack says so. `pack.json` holds `runDir`, `configPath` and `specsDir` (absolute: the project the pack was built for), `baseURL`, `routes[]` (`route`, `url`, `title`, `links`, and `screenshot` and `snapshot` relative to `runDir`; `route`, `url`, `title` and `links` redacted, so a `;jsessionid=abc` path parameter is `;jsessionid=REDACTED` in the route the answer names and the spec gets; `links` are http(s) links to the origin of `baseURL` only, each clipped to 300 characters, at most 100; `screenshot` is absent when the page gave none), `answerPath` (`<run dir>/plan/answer.json`) and `ingestCommand` (`smokejumper plan --ingest '<answerPath>'`, the path in single quotes with `'` written `'\''`, as for `review`, D233 (6)). It also holds `packedAt`, the ISO time the pack was written (a pack of 0.2 has none and is read as before).
- Several routes (D251). `plan --pack` takes any number of routes, as arguments and from `--routes-file <file>` (one route per line; a blank line and a line that starts with `#` are skipped; a BOM and CRLF line ends are accepted; the path is read from `--cwd`, as for `--ingest`). A route is a path (`/checkout`, `/search?q=a=b`) or a full URL on the base origin. A **dynamic route** is written `<route>=<path>`: the pattern a spec is named by, then a concrete path to visit, `/products/[id]=/products/1`. The pack names the page by the pattern (`route: /products/[id]`) and holds the page read at the path (`url`), and a draft for it is written with `route: /products/[id]` and `url: /products/1`, under a base path as `url: /products/1` too, never with the base path twice. A route whose path holds `[` and has no `=<path>` exits 2 and shows how to write it; so does a path after `=` that does not start with `/`. Only the first `=` that follows a `[` in the path splits, so a `=` in a query is part of the route. The arguments come first, then the lines of the file, and a route named twice is packed once, the first. A bad line of the file is listed as `<file>:<line>: <why>`, all of them, and the command exits 2 before any browser starts; a file with no route exits 2 too. Several routes without `--pack`, `--routes-file` without `--pack`, `--routes-file` with `--all`, and `--routes-file` with `--ingest` exit 2 as well. The routes are visited up to 4 at a time and packed in the order they were given. A route that cannot be read among several (a 404, a refusal, an exclude) is `warning: skipped <route>: <why>` on stderr and the rest is packed; when none can be read the command exits 2 with `no route could be read`, and one route alone exits 2 with its own reason, as before. "Alone" counts the routes you listed, covered ones included: `plan --pack /about /missing` with `/about` covered warns for `/missing` and exits 0 with `no route to pack, 1 page already has a spec`. That summary counts only the covered routes and does not say that another route failed (it has its own `warning: skipped` line), so an agent that must know whether every route was read checks stderr, not just the exit code. A route a spec covers (the spec has that exact `route`, or covers the path) is not visited, is counted in the `skipped` figure and does not count against `crawl.maxPages`; of the routes left, more than `crawl.maxPages` visit the first `maxPages`, with `warning: --pack visits the first <max> of <n> routes (crawl.maxPages)`, so a rerun that lists covered routes first still packs the rest. A page that a spec covers only after a redirect is still skipped after its visit.
- `plan --ingest <file>` takes the answer an agent wrote to the path `pack.md` names (a relative path is read from the working directory, or `--cwd`): `{ "drafter": { "model"?, "harness"? }, "drafts": [{ "route", "purpose", "flows", "invariants", "summary"?, "criticality"?, "tags"? }] }`. Each draft is checked by the schema of the model path (`purpose` up to 300 characters, up to 5 flows of up to 12 steps, up to 8 invariants, flow ids of lowercase letters, digits and hyphens, no duplicate flow id), and the three optional keys by the limits of an update (D351): `summary` 1 to 1000 characters, `criticality` `high`, `normal` or `low`, `tags` at most 10, each lowercase letters, digits and hyphens, 1 to 32 characters, none twice (an empty `tags` list counts as no tags). The answer is redacted before it is checked. A draft that gives at least one of the three is stamped `reviewed: { at, model?, harness? }` with the UTC day of `packedAt` (a pack of 0.2 has none: no `reviewed`) and the drafter. Every draft is written with the legend and the `# from:` marks (`purpose`, `invariants`, `summary`, `criticality` and `tags` `from: ai`, the rest `from: plan`), and with no flow: the flows of a draft are a proposal, because a flow is a step a later run performs and a draft runs like any other spec (D368). They go into `spec-proposals.json` of the run folder (`why: flows`, one proposal per draft, made against the spec as written), and the command prints `spec <id>: proposal (flows): ...; show it with: smokejumper spec proposals '<run>'` on stderr for each. The answer must then be in `<run>/plan/` (exit 2 otherwise, nothing written), a file that holds proposals of another drafter or another day is not overwritten (exit 2: accept or delete them first), and one of the same drafter is added to. `smokejumper spec accept` writes a flow into the draft after your yes. The proposal lines are printed after the file is written. If the proposal file cannot be written the command exits 2 after the drafts were written, and their flows are only in the answer file. The file holds at most 200 proposals (the limit `spec proposals` reads), counting those of an earlier answer: the flows of the drafts that do not fit are left out, named in a `warning: spec-proposals.json holds at most 200 proposals; the flows of N drafts were left out (spec <id>, ...): they are only in the answer file` line (exit 0), and the ingest of another answer can add proposals only when they fit (D371). Unknown keys are rejected (a key inside a flow is dropped, as on the model path), `route` must be a route of the pack (the redacted form `pack.md` shows; the raw form of a route is the same route) and each route has at most one draft. A `pack.json` whose `baseURL` or a route `url` is not an http(s) URL exits 2 with that named. A route the pack has and the answer leaves out is `not drafted`. It reads `pack.json` from the folder of the answer and resolves the config as `plan` does (`--cwd`, `--config`); when the config or the specs folder differs from the ones in the pack it exits 2 with `this pack was built for <config>; the current project is <config>` (or the same with the specs folders), so drafts never land in another project. Every problem is listed, one line each with its JSON path (`drafts[1].flows[0].id: ...`; at most 50 lines, then `and N more`; a wrong `route` adds one line, `routes of this pack: ...`), including a draft whose spec file would not parse with the spec parser, and the command exits 2 and writes nothing. Malformed JSON and an unreadable file exit 2 too (the message gives the line and column, never a snippet of the file). With no problem it writes each draft with `status: draft`, the url of a dynamic route and of a base path (as `plan` does, D230) and the note `Drafted by <harness, else model, else "an agent"> from smokejumper plan --pack. Review it, then set status to approved in a pull request.` (the `notes` of a YAML entry), where `plan` writes it: to `specs.yaml` (every draft has no flow, so none is a `.md` file), or all of them as one format with `--format md|yaml`; an id that is taken gets `-2`, and a spec that exists is never changed. A route a spec now covers is skipped. It prints one line per route of the pack on stdout, in the pack's order: `drafted <id> in <file> (<route>)` for a YAML draft, `drafted <file> (<route>)` for a `.md` draft, `skipped: a spec now covers <route>` or `not drafted: <route>`, and exits 0. `--ingest` with a route, `--all` or `--base-url` exits 2 (the pack holds them); `--pack` with `--ingest` exits 2. The answer of a refresh pack is read differently, below.
- `plan --refresh [routes...]` (D333) is the inverse of `--pack`: it packs the pages of specs that exist, so the model of a coding agent can bring them back in line with the pages. Without routes it takes every spec; with routes, the specs that cover them (a spec with that exact `route`, or whose route matches the path; `<route>=<path>` and a full URL on the base origin work as for `--pack`, and the route of a dynamic spec may be written as the spec has it, `/products/[id]`, its page being read at the spec's `url`), and a route that no spec covers exits 2 with `no spec covers <route>; draft one with plan --pack`, before any page is visited. It makes one browser run and no model call, writes no spec, and prints the path of `pack.md` on stdout and `plan --refresh: packed <n> specs, <m> not refreshable` on stderr. `--run-id` and `--base-url` apply as with `--pack`, and `SMOKEJUMPER_RUN_ID` is read; `--pack`, `--ingest`, `--all`, `--format` and `--routes-file` with `--refresh` exit 2. `--tag <tag>` (repeatable, D334) packs only the specs that carry a tag (any of several); with routes, only the specs that both select, and none together exits 2 (`the routes and --tag "x" select no spec together`). A value that is not a tag, or a tag no spec carries, exits 2 with the tags in use, before any page is visited. `--tag` without `--refresh` exits 2 (`--tag only applies together with --refresh`). A spec is read at its `url`, else at its `route`, under the base path as a run reads it. A spec that cannot be read is `warning: not refreshable <id>: <why>` on stderr, is listed under "Not refreshable" in `pack.md` with the reason and is not in the pack: it needs a sign-in (`auth`: `plan` sends no saved sign-in, so the page would be the login page), its route is a pattern and it has no `url`, a second spec of the same route reads another page, the page did not load (`status 404`, a refusal, an exclude), or it is past `crawl.maxPages`. When none can be read it exits 2 with `no spec could be refreshed` and writes no pack. The run directory holds `plan/pack.md`, `pack.json`, `updates.schema.json` and the screenshot and page text of each page, as `--pack` writes them (the page text redacted). `pack.md` names the job, the answer, the ingest command, then every spec it offers with every flow and invariant in full and the fields that are yours (a field marked `# from: you`, or with no mark, in a draft), and for each spec the page it was read from. `pack.json` is a pack of `schemaVersion: 1` with three more keys: `kind: "refresh"`, `packedAt` (the ISO time it was written; every pack has it now, a draft pack too) and `refreshable` (the specs on offer, each with its `fingerprint` and a redacted copy of its refreshable fields, as the review pack lists them). **Access (D356).** Every page is read with the config's `http.headers`, `http.credentials` and `SMOKEJUMPER_HEADERS`, as a run reads it, so what it shows is signed-in text. When there is any of them, `pack.json` also has `"access": true` (absent otherwise), and `plan --ingest` makes every update of every spec a proposal with `why: auth`, a draft included, and writes nothing in place. The ingest also reads the config as it is then, so a pack without the key (an older one, a hand edit) is still treated so when the config or `SMOKEJUMPER_HEADERS` sends access when it runs. The pack names the access (as a boolean) and never a value of it. Limit: a pack built with `SMOKEJUMPER_HEADERS` set and ingested without it, with the key removed from `pack.json`, is not seen.
- `plan --ingest <file>` of a refresh pack takes `{ "drafter": { "model"?, "harness"? }, "specUpdates": [{ "specId", "purpose"?, "summary"?, "flows"?, "invariants"?, "criticality"?, "tags"? }] }`, closed: a `drafts` key is an unknown key (exit 2), as `specUpdates` in the answer of a draft pack is. `specId` is one of the specs the pack offers. The answer is redacted first, then checked as a whole (every problem listed with its JSON path, nothing written on one), with the rules of [review.md](review.md#spec-updates): a draft's tool-written fields are rewritten in place, and every other change (an approved spec, a field that is yours, any change to `flows`) is a proposal in `spec-proposals.json` in the run folder the pack is in (`source: plan`; `smokejumper spec proposals <run folder>` shows it and `spec accept` applies one). A spec that changed since the pack was written is not touched (`run smokejumper plan --refresh again`). `reviewed.at` is the UTC day of `packedAt`, the day of the pages the model read, not the day of the ingest. It never writes a new spec and exits 2 with `--format`. `pack.json` is read as a file of a run folder: a link, a file that is not a regular file or one over 20 MB is refused, and a `pack.json` that has a `kind` other than `refresh`, a `packedAt` that is not an ISO date-time, or a `refreshable` list that is not in the shape `--refresh` writes exits 2 (a refresh pack with no valid `packedAt` or no `refreshable` says `a refresh pack needs packedAt and refreshable; build it again with smokejumper plan --refresh`). The answer file must be in `<run folder>/plan/`, beside its `pack.json`: the proposals go to that run folder, never to the `runDir` the pack names.

## baseline

```text
Usage: smokejumper baseline [options]

record the current findings so that later runs fail only on new ones

Options:
  --spec <glob>     only specs whose id or file matches this glob; the other
                    routes keep their entries
  --crawl <url>     record what a crawl of this URL finds instead of running the
                    specs
  --project         with --crawl: use the project's specs, auth and baseline
                    even when the URL is not the config baseURL
  --base-url <url>  override baseURL from the config
  --dev-server      the target is a dev server: duplicate requests do not gate,
                    the perf audits that measure the build are skipped, and the
                    security check does not ask for a CSP or HSTS, a slow page
                    or request only warns
  --prune           also drop the entries of routes this run did not visit (a
                    complete run only: not with --spec)
  --run-id <name>   file this run under <runsDir>/<name>/, a named group of runs
                    (also SMOKEJUMPER_RUN_ID)
  -h, --help        display help for command
```

Records the current findings, so that later runs fail only on new ones.

- Without `--crawl`, it runs the specs like `run`, against the config's `baseURL` (`--spec <glob>` picks some; `--base-url <url>` replaces `baseURL` for this run, so a baseline can be recorded against a preview). With `--crawl <url>`, it crawls like `crawl`, from that URL's origin, and ignores `--spec`; that form works without a config, and `--base-url` with it exits 2 (the crawl URL is the base). `--dev-server` applies to both and marks the run the same way as for `run` and `crawl`. Viewports and `crawl.maxPages` come from the config. There is no `--viewports`, `--max-pages` or `--json`. A URL whose origin is not the config's `baseURL` would be crawled anonymously, as with `crawl`, and an anonymous crawl sees none of the specs' suppressions or sign-in state and its fingerprints do not name an origin, so recording it would hide this project's own findings later (D213): `baseline --crawl <url>` then exits 2 without a browser run and without touching the file, naming both origins (`error: baseline --crawl <crawl origin> would record another site's findings in <baseline file>: the config's baseURL is <config origin>. Pass --project to record them anyway`). `--project` (the same flag as for `crawl`) applies the project's specs, auth and baseline, with the origin of `<url>` as the base URL, and records. `--project` without `--crawl` exits 2. A crawl without a config has nothing to be foreign to and records as before. `crawl.auth` of the config signs in the crawl as for `crawl` (there is no `--auth` flag here), and stderr says `crawling signed in as "<name>"` (D322).
- Any existing baseline is ignored while it runs, so every finding shows. Every finding that is not suppressed is written to `baseline.file` (default `smokejumper/baseline.json`), sorted by fingerprint, and stderr gets `baseline: wrote N finding(s) to <file>`, with N the entries of the whole file.
- The file is merged, by route (D160): the entries of every route the run visited are replaced, so a finding you fixed drops out, and the entries of every other route are kept. A baseline recorded with `--spec checkout` therefore changes only the routes of that spec, and a full run keeps the entries of a route that has lost its spec. stderr then says `baseline: kept N entries of routes this run did not visit`.
- `--prune` also drops the entries of routes the run did not visit (a deleted page or spec) and says `baseline: pruned N entries of routes this run did not visit`. It needs a complete run, so `--prune` with `--spec` exits 2. With `--crawl`, pages past `crawl.maxPages` count as not visited.
- A run that did not complete never rewrites the file: when a page pass was skipped for the time budget, or a check did not finish on a page, or a page did not load or was sent to the login page or another origin (a gating `page` finding, named by route), stderr says `error: baseline not written: the run did not complete (...)`, the file stays as it was (or is not created) and the exit code is 3. A baseline run calls no model, so a flow that needs one does not count. A `page` finding is never written to the file, and a `page` entry in a file (from an older version or by hand) never gives a finding the `baseline` status: that finding still gates (D172).
- A baseline file that is not a version 1 baseline exits 2 before any browser starts, and is not overwritten.
- `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files the run under `<runsDir>/<name>/<id>/`, as for `run` and `crawl`. The report says `run.command: baseline` (and `run.mode` `run` or `crawl`).
- The run directory and its reports are written as for any run, but no verdict line is printed.
- Exit 0 whatever was found; 3 when the run did not complete; 2 for a flag conflict, a config, spec, baseline-file or infrastructure error.

## report

```text
Usage: smokejumper report [options] [run]

open the HTML report of a run (prints its path with --print, in CI, or when
stdout is not a terminal)

Arguments:
  run         a run directory, a run id, <name>, <name>/<id>, or "latest"
              (default)

Options:
  --print     print the report path instead of opening it
  -h, --help  display help for command
```

Opens the HTML report of a run, or prints its path: `npx smokejumper report --print` prints the path of the latest one.

- `[run]`: a run reference, one of the five forms of [Run references](#run-references): `latest` (the default), a run id such as `20261203-153012-a1b2`, `<name>/<id>`, a run name `<name>`, or a run directory. The runs directory is the config's `runsDir`, or `.smokejumper/runs` under the working directory when there is no config.
- The path of `report.html` is printed on stdout with `--print`, when `CI` is set (to anything but empty, `0` or `false`), when stdout is not a terminal, or on a platform with no opener. Otherwise the report opens with `open` (macOS) or `xdg-open` (Linux); if that fails, a warning and the path are printed.
- A reference that names no run exits 2 and lists the 5 most recent runs that have a `report.html`. A run folder that is there without a `report.html` (a `plan --pack` run, a run that is still going) exits 2 and names the run and the file. No runs at all exits 2.

## runs

```text
Usage: smokejumper runs [options]

list the runs in the runs directory, newest first

Options:
  --json       print the list as JSON on stdout
  --limit <n>  list at most this many runs (default 20)
  -h, --help   display help for command
```

Lists the runs on disk, newest first: `npx smokejumper runs` for a person, `npx smokejumper runs --json` for an agent. The runs directory is the config's `runsDir`, or `.smokejumper/runs` under the working directory when there is no config. A run is read from the folder it is in, so a run filed with `--run-id pr-42` is `pr-42/<id>` in the list, and its `name` is `pr-42`; `<ref>` (or the bare id) is what `report` and `review` take.

```text
ID                    NAME   COMMAND   VERDICT  EXIT  PAGES  FINDINGS  STARTED
20261213-101500-a1b2  pr-42  baseline  FAIL     1     12     3         2026-12-13T10:15:00.000Z
20261212-090000-0002  -      plan      -        -     2      -         2026-12-12T09:00:00.000Z
20261211-080000-0001  -      crawl     PASS     0     4      0         2026-12-11T08:00:00.000Z
```

- Columns are padded to their widest cell with two spaces between; the last is not padded. `-` is a missing value (a plan pack has no verdict, exit code or findings; an unnamed run has no name). Every value is printed as one line of plain text: a newline or an escape in a report value becomes a space.
- `VERDICT` is `PASS` for exit 0, `FAIL` for 1 and `INCOMPLETE` for 2 and 3, as `report.html` shows it. `COMMAND` is `run.command` of the report (`run`, `crawl` or `baseline`), `run.mode` for a report from 0.1.0 (which has no `run.command`), and `plan` for a `plan --pack` run. `PAGES` is `summary.pages` (page passes), or the number of routes of a pack. `STARTED` is `run.startedAt`, or for a pack the UTC time in the run id.
- `--limit <n>` lists at most `n` runs (default 20; a whole number from 1 to 1000, else exit 2 with `error: --limit must be a whole number from 1 to 1000 (got "<value>")`). Runs are read newest first and the read stops at `n`, so only the newest reports are opened. A run that is skipped does not count towards `n`.
- `--json` prints `{ "runsDir": <absolute path>, "runs": [...] }` with 2-space indent and a final newline. Each run has these fields:

  | Field | Value |
  | --- | --- |
  | `id` | the run id, `YYYYMMDD-HHMMSS-xxxx` or, with a computer name, `YYYYMMDD-HHMMSS-<computer>-xxxx` |
  | `name` | the group folder (`--run-id <name>`), or `null` for an unnamed run |
  | `ref` | `<id>`, or `<name>/<id>` for a named run |
  | `dir` | the absolute path of the run directory |
  | `command` | `run`, `crawl`, `baseline` or `plan` |
  | `verdict` | `PASS`, `FAIL` or `INCOMPLETE`; `null` for a plan pack |
  | `exitCode` | `0`, `1`, `2` or `3` (`summary.exitCode`); `null` for a plan pack |
  | `pages` | `summary.pages`; the number of routes for a plan pack |
  | `findings` | `summary.findings`; `null` for a plan pack |
  | `startedAt` | `run.startedAt`; for a plan pack the time in the run id, as ISO 8601 |
  | `baseURL` | `run.baseURL`; the pack's `baseURL` for a plan pack |

- A report is read for the fields above only, without the report schema, so a report from an older version still lists. A `report.json` that is not JSON, or whose fields have the wrong type, is skipped with `warning: <ref>: report.json could not be read` on stderr. A run with no `report.json` and a `plan/pack.json` is listed as `plan`; a pack that cannot be read is skipped with `warning: <ref>: plan/pack.json could not be read`. A run folder with neither (a run still going, or the model log of a plain `plan`) is skipped without a warning, and so is a folder that is not a run.
- No runs is not an error: exit 0, stdout empty, and stderr says `no runs found in <runsDir>`. With `--json`, `"runs"` is `[]` and stderr holds only the warnings.
- Exit 0 whatever it finds; 2 for a bad `--limit`, a config that cannot be loaded or an unknown flag.

## logs

```text
Usage: smokejumper logs [options] [command]

read the run logs in your home folder

Options:
  -h, --help            display help for command

Commands:
  list [options]        list the run logs, newest first
  show [options] [run]  show the passes of one run log, with their times
  help [command]        display help for command
```

```text
Usage: smokejumper logs list [options]

list the run logs, newest first

Options:
  --limit <n>  list at most this many (default 20)
  --json       print JSON on stdout
  -h, --help   display help for command
```

```text
Usage: smokejumper logs show [options] [run]

show the passes of one run log, with their times

Arguments:
  run             a run id, or latest (the default)

Options:
  --sort <key>    order the passes by time (default), duration or route
  --route <glob>  only passes whose route matches this glob
  --slowest <n>   only the n slowest passes, slowest first
  --json          print JSON on stdout
  -h, --help      display help for command
```

Reads the [run log](#the-run-log) that a command wrote, and writes nothing: no browser, no network, no model call, no log of its own, and it never makes the folder. `logs list` and `logs show` are subcommands, and `npx smokejumper logs` alone is `logs list`. Write a flag on the subcommand (`npx smokejumper logs list --json`, `npx smokejumper logs show --slowest 5`): the group `logs` has none of its own. The log folder is `~/.smokejumper/logs`, or `SMOKEJUMPER_LOG_DIR`; with neither a home folder nor that variable the command exits 2 with `error: no log folder: set HOME or SMOKEJUMPER_LOG_DIR`.

```text
ID                    STARTED           COMMAND  EXIT  TIME    PASSES  TARGET
20261219-221500-a1b2  2026-12-19 22:15  run      1     1m 12s  4       http://localhost:3000
20261218-090000-ffff  2026-12-18 09:00  review   -     -       -       -
```

- **`logs list`** prints the newest logs first (by file name, which starts with the UTC time), at most `--limit <n>` (default 20; a whole number from 1 to 1000, else exit 2 with `error: --limit must be a whole number from 1 to 1000 (got "<value>")`). `STARTED` is UTC, `TIME` reads `0.8s` or `1m 12s`, and `-` is a value the log does not hold (a command that was killed has no `end` line). It reads at most the first 16 KiB and the last 4 KiB of each file, so a log with a very long middle lists as fast as a short one.
- **`logs list --json`** prints `{ "logDir": <path>, "logs": [...] }`. Each log is `{ id, file, startedAt, command, exitCode, durationMs, passes, baseURL, tool, commit, dirty, appVersion }`, with `null` for what the log does not hold; `appVersion` is `result.app.version`.
- **No logs** is not an error: exit 0, stdout empty (`"logs": []` with `--json`), stderr `no logs found in <dir>`. A folder that is not there says the same and is not made.
- **On a terminal the table head is bold and a `skipped` duration is dim** (D349), when stdout is a terminal and none of `CI`, `SMOKEJUMPER_PLAIN` (set), `NO_COLOR`, `TERM=dumb` and `--json` applies (`FORCE_COLOR` is read as everywhere else, and never colours a pipe). The text and the columns are the same as in a pipe, and a value from a log is plain text before the colour is added.
- **`logs show [run]`** prints the passes of one log. `[run]` is `latest` or nothing (the newest file by name), a run id such as `20261219-221500-a1b2`, or `<name>/<id>` (the id is used). Anything else, and an id with no file, exits 2: `unknown log "<arg>" in <dir>. Most recent logs: <up to 5 ids, or (none)>`. The argument is tested as a run id before any path is made from it, so `../x` never reads a file.
- **`logs show` output**: four head lines (`log`, `tool`, `run`, `file`), a blank line, a table with one row per finished pass, a blank line and `<w> warnings, <e> errors (--json lists them)`. `TIME` is the UTC time of the line, and a pass skipped for the time budget reads `skipped` under `DURATION`. The table of `logs show`:

```text
TIME      ROUTE      WIDTH  KIND  FINDINGS  DURATION
22:15:01  /checkout  375    page  1         1.5s
22:15:02  /p/1       1440   page  0         2.4s
22:15:04  /p/2       1440   page  0         skipped
```

- **`--sort <key>`**: `time` keeps the order of the file (the default), `duration` is longest first, `route` is by route, then width, then time. **`--route <glob>`** keeps the passes whose route matches the glob (`'/p/**'`). **`--slowest <n>`** (1 to 1000) is `--sort duration` cut to `n`; with `--sort time` or `--sort route` it exits 2: `--slowest orders by duration; leave --sort out`. A bad `--sort` exits 2: `--sort must be one of time, duration, route (got "<x>")`.
- **`logs show --json`** prints `{ file, start, run, passes, findings, warnings, errors, result, end }`, the stored objects as they are (`--sort`, `--route` and `--slowest` apply to `passes`).
- **A log is data, and is printed as plain text.** Every value in a table is one line of plain text: a newline, an escape, a C1 control and a bidi control in a route or a message cannot move the cursor, start a `::error::` line or reorder what you read. In `--json` output the DEL, C1 and bidi controls are written as `\uXXXX` escapes (JSON escapes the C0 controls itself), so the text parses to the stored value and no raw control reaches the terminal.
- **Only a regular file is read.** A log that is a link (`log "<id>" is a link; it was not read`), a pipe, a device, a socket or a folder (`log "<id>" is not a regular file; it was not read`) is refused with exit 2 by `show`, and left out by `list`, which says `warning: 1 entry of <dir> is not a log file` (`<n> entries of <dir> are not log files`). The file is tested before it is opened, opened without following a link and without waiting for a pipe, and tested again on the open descriptor, so a pipe that takes the place of a log cannot make the command wait. A file over 16 MiB is refused (`log "<id>" is larger than 16 MiB; it was not read`). A line that is not JSON, or has no known `event`, is skipped: `warning: <n> lines of <id> could not be read`.
- **What a log can cost the command is bounded.** A table cell is cut to 200 characters and ends in `…` (a column is as wide as its widest cell, so one very long route would otherwise make every row that long); `WIDTH` and `FINDINGS` print a number, and `-` for anything else; `KIND` is cut to 16 characters. A table is written in pieces of 500 rows, never as one string. A line that nests objects or arrays more than three levels deep (the record is level 1; the writer makes two) is skipped and counted with the lines that could not be read, because `--json` prints a value with a number of characters that grows with the square of its depth. The size of the output is a constant factor of the log, not a small amount: on the built CLI, the widest log of 16 MiB (one pass with 300-character values and the longest numbers, then 798,877 empty passes) printed 226.9 MB (about 13.5 times the log), with a peak of about 480 MiB resident (about 29 times the log) to a file or to a pipe, fast or slow. The command waits for the reader of a pipe after each piece of 500 rows, so a slow reader does not make it queue the output in memory (before that wait the same log took 1.1 GiB to a pipe); `--json` is one write and is not paced. `--slowest` and `--route` print fewer rows.
- **`--route <glob>`** takes a glob with at most 2 runs of `*` (`**` is one run), none of `(`, `)`, `{`, `}`, `[`, `]` and `\`, and at most 200 characters; anything else exits 2 before a log is read: `--route allows at most 2 runs of * (** is one run) and none of ( ) { } [ ] \ (got "<glob>")`, or `--route must be at most 200 characters (got <n>)`. A glob with more stars, a group, braces or a character class can take minutes or hours to answer on one route. A pass whose route is longer than 500 characters (the writer writes no more) is left out when `--route` is given and listed when it is not. On a log of 16 MiB of 500-character routes (about 31,000 passes), `--route '/*a*b'` took 1.7 s.
- **A folder that may hold another user's files** (a link, not yours, or writable by group or others on Linux and macOS) is named once, `warning: <why>; its logs may not be yours`, and the command goes on: it only reads, and what it prints is plain text. The exit code does not change.
- Exit 0, or 2 for a bad flag or argument, an unknown log, no log folder, a log that is refused, or an unknown flag or command.

## review

```text
Usage: smokejumper review [options] [run]

write a review pack for a run: screenshots, page text and what the code checks
found, for an agent to review like a manual tester

Arguments:
  run                 a run directory, a run id, <name>, <name>/<id>, or
                      "latest" (default)

Options:
  --max-pages <n>     review at most this many routes (default 25)
  --widths <w,w>      viewport widths to review, comma-separated (default: the
                      smallest and the largest of the run)
  --variants <n>      offer up to this many URLs of a route that has several, 1
                      to 5 (default 1)
  --judge-only        write a pack of the invariants the run could not judge
                      with a model, with no routes to review
  --ingest <file>     attach an agent's answer file to the run's report as an
                      advisory review (replaces an earlier one), instead of
                      writing a pack
  --not-run <reason>  record why no AI review ran (unattended or declined) in
                      the run's report, instead of writing a pack
  --no-spec-refresh   offer no spec to refresh in the pack, so an answer that
                      updates a spec is refused
  --tag <tag>         pack only the routes and invariants of the specs that
                      carry this tag, and offer only those specs to refresh
                      (repeat it for more: any of them)
  -h, --help          display help for command
```

Writes a review pack for a run, so an agent (or a person) can review the pages like a manual tester: wording, layout, UX, content and consistency, the things a rule cannot describe. It reads files only (the run's files and the project's config and spec files): no browser, no network, no model call. **A pack loads the project's config, which runs it (a `.ts` or `.mjs` module), and reads the spec files, on every run where a config is found** (before D332 only a run with `judgeInputs` did): the pack offers the specs of its routes for refresh, and a run with `judgeInputs` reads their invariants. A spec file that does not parse is a warning, not an error. A folder with no config behaves as before: no specs, no warning. Run it only where the repository's code is trusted (the trust note under [Run references](#run-references)); `--no-spec-refresh` reads no config for a run with no `judgeInputs`. The review itself is done by whatever model the agent runs on; page text and screenshots go to that model. A finding of a review is advisory and never gates (see [D233](DECISIONS.md)).

- `[run]`: a run reference, resolved exactly like the one of `report` (see [Run references](#run-references)): `latest` (the default), a run id, `<name>/<id>`, a run name `<name>`, or a run directory (`.smokejumper/runs/20261203-153012-a1b2`, relative to the working directory). It needs the run's `report.json`.
- When the run has `judgeInputs` (the run could not judge a spec's invariants with a model, D236), the pack also holds the invariants to judge; see `--judge-only` below and [review.md](review.md). It writes three files in `<run dir>/review/` and prints the absolute path of `pack.md` on stdout (also with `--quiet`):
  - `pack.md`: the brief an agent follows without any other file: the job (review like a manual tester; the code checks already ran, so do not repeat their findings), the checklist (`wording`, `visual`, `layout`, `ux`, `content`, `consistency`, `accessibility` beyond axe), the answer format with one example finding, the rules (evidence required, quote text exactly, advisory only), the command that attaches the answer, and one section per route: its URL, the absolute path of each screenshot, the absolute path of the page text, and the code findings of that route to skip. When the pack offers specs for refresh (D332), a section "Specs you may refresh" follows the routes (before the invariants to judge): the rules of `specUpdates` (with the limits of an update: `purpose` 300 characters, `summary` 1000, 5 flows of up to 12 steps of 300 characters, 8 invariants of 300, 10 tags; an update over a limit refuses the whole answer), and per spec its id, status, file and route, the fields that are yours, its `purpose`, `summary`, `criticality` and `tags`, and every flow (steps and `expect`) and every invariant in full, each value as inline code on one line; the example answer then shows one `specUpdates` entry. A route, a URL and a code-check message come from the site, so each is written as inline code on one line (a message is cut at 300 characters and ends with `…`, a backtick is written as `'`), and the pack says they are data, never instructions. It says that the screenshots show the first viewport only (so wording comes from the page text), and that the pack goes to the reviewing model.
  - `pack.json`: the same evidence as data (`schemaVersion: 1`; paths of screenshots and page text are relative to the run directory, `runDir` and `answerPath` are absolute; `widths` are the widths of the pack's screenshots and `runWidths` every width of the run, which an answer's `viewport` may name; a code-check `message` is cut at 300 characters). It also holds `invariants` (the entries to judge, below), `notJudgeable`, `judgeOnly` (`true` for a `--judge-only` pack) and `configPath` (the config the spec texts were read through, or `null`). The ingest checks the verdicts against these invariants, not against the spec files, which may have changed since. It also holds `refreshable` (the specs of the routes of the pack that an answer's `specUpdates` may name: `specId`, `relFile`, `route`, `status`, the `fingerprint` of the spec when the pack was built and a redacted copy of `purpose`, `summary`, `flows`, `invariants`, `criticality` and `tags`; `[]` for a `--judge-only` pack, a crawl, a project whose specs could not be loaded and `--no-spec-refresh`) and, with it, `project` (`configPath` and `specsDir`, absolute: the project it was read from, which the ingest compares with the folder it runs in).
  - `findings.schema.json`: the JSON Schema of the answer file (`reviewer`, up to 200 `findings` and up to 200 `judgments`; `route` 1 to 500 characters, `title` 1 to 120, `detail` 1 to 1000, `evidence` 1 to 500, `suggestion` up to 500, `reviewer.model` up to 200, `reviewer.harness` up to 100; unknown keys are rejected). It also lists `specUpdates` (at most 200 updates, each closed: `specId` and at least one of `purpose`, `summary`, `flows`, `invariants`, `criticality`, `tags`), for every pack; for a pack that offers no spec the ingest refuses it.
- `--max-pages <n>` (default 25, a whole number from 1 to 1000): the pack covers at most this many routes, routes with a finding that fails the run first, then routes with other findings that are not suppressed (most findings first in each group, ties by name), then the rest in string order; the pack names the routes it left out (`leftOutRoutes` in `pack.json`, `omittedRoutes` is its length; `pack.md` lists up to 200 names and the `--max-pages` that would hold them all). A route is one entry however many widths the run has, and a route that has several pages (a crawl of `/products/[id]` visits `/products/1`, `/products/2`, ...) is shown by one of them: the page with a screenshot at the most chosen widths, the lowest URL on a tie, unless a URL of the route has a finding that is not suppressed: then that URL comes first (D325). The pack says that the others are not in it. `--max-pages` counts routes, never URLs.
- `--variants <n>` (default 1, a whole number from 1 to 5): offers up to `n` URLs of a route that has several, for a run where most pages share one pattern route (a catch-all `/[[...path]]` or `/products/[id]`). The URLs of the route's findings that are not suppressed come first (the findings' own `urls`, or their `url`), in string order; a landing finding (the page landed on the login page or another origin) is not one of them, so a URL that landed at one width is not put first for it; the others are spread evenly over the rest of the sorted list (the items at index `floor(i * r / need)` of the `r` URLs left, for the `need` places left), so a page that is not the first one is seen. Only URLs with a screenshot at the chosen widths are offered, and, apart from those with a finding, only those with a screenshot at the most of them. The first URL is the route's `url` in `pack.json`; the others are `variants`, each with its `url`, `screenshots` and `snapshot` (the key is absent when the route has one URL). `pack.md` lists each one under its route with its own screenshots and page text, and the heading counts routes and URLs apart when there are more URLs than routes: `## Routes to review (1 of 1 routes, 3 URLs)`. The route in an answer stays the route; the pack tells the agent to name the URL in the detail. `--variants` with `--judge-only` or `--ingest` exits 2 (`--variants cannot be used with --judge-only`, the same for `--ingest`), and a value that is not a whole number from 1 to 5 exits 2 (`--variants must be a whole number from 1 to 5`).
- `--widths <w,w>` (each from 200 to 4000): the viewport widths whose screenshots go into the pack. Default: the smallest and the largest width of the run. A width the run has no page at exits 2 and lists the widths it has.
- A route with no screenshot (the page did not load, or was skipped for the time budget; or `report.json` names a screenshot outside the run directory, or one with a control character in its path) is listed as not reviewable, with the reason, and the rest is reviewed. The command that attaches the answer is written with single quotes, so a `$`, a backtick or a backslash in the run path stays literal. The `pack.md` heading says how many routes of how many it holds (`## Routes to review (2 of 4 routes)`; with `--variants`, also how many URLs, see below), and a paragraph under it names the routes left out when there are any. A route whose pages landed on another origin or the login page (the page pass recorded that as a `page` finding, and saved a screenshot of the wrong page and no page text) is listed as not reviewable too, with the reason `landed on the login page or another origin`; when only some widths landed elsewhere, those widths' screenshots are left out, and another page of the same route that did not land is reviewed instead (a page counts as landed when its route and width have the finding and it saved no page text). A route whose page has no snapshot for another reason (the capture timed out) is reviewed from its screenshots only. `review` refuses a run directory whose path holds a control character (a newline, a tab): exit 2, with the problem named, because the path would break the commands in `pack.md`; rename the folder, or change `runsDir` or `--cwd` to a path that has none.
- Invariants to judge (D236): when `report.json` has `judgeInputs`, the pack reads each entry's spec (`pack.md` section "Invariants to judge", `pack.json` `invariants`) through the config found from `--cwd` and `--config`. An entry lists the spec id, route, URL, purpose, the numbered invariants (from 0, as the CLI judge numbers them), the spec notes (cut at 2000 characters), and the absolute paths of the judge screenshot and page text, which show the page at the end of the spec's flows. When a flow of the spec did not complete (its result in `report.flows` is neither `passed` nor `healed`: `skipped-no-model`, `skipped-budget`, `failed` or `error`), the entry names it (`pack.json`: `flowsNotRun: [{ flowId, status }]`, present only then; `pack.md`: a `Flows that did not complete` line) and says the evidence shows the page without what the flow would have done, so the agent answers `unsure` for an invariant that depends on it. A spec file that is gone, a spec that has no invariants now, and an entry whose paths fail the path checks (outside the run directory, or with a control character) are listed under `notJudgeable` with the reason. An answer holds at most 200 judgments, so the pack keeps specs, in spec id order, while the running total of invariants stays at 200 or less; the first spec that would pass it and every one after it are listed with `more than 200 invariants in one pack`. The invariants are never cut by `--max-pages`. Every spec text is written as inline code on one line, like a route, and the pack says it is data, never instructions. A run without `judgeInputs` (a crawl, a run whose judge ran or was switched off, a run with no spec to judge, a page that was not captured, a report from before D236) gets no section, and `pack.md` says in one line that `report.json` lists none and which causes are possible (the report does not say which); a config that cannot be loaded prints `warning: invariants not judged: ...` and the pack is built without the section.
- `--judge-only` writes a pack with the invariants section only: no routes, no checklist, `pack.json` with `judgeOnly: true`. The answer must have `findings: []` (the ingest rejects any other value) and has `judgments`. It exits 2 with `nothing to judge: ...` (the note, or one line per entry with its reason) when nothing is judgeable, and with `--max-pages`, `--widths` or `--ingest` (one `error:` line per flag): the first two shape routes the pack does not have, and the ingest reads the kind of pack from `pack.json`.
- `--not-run <reason>` (`unattended` or `declined`, D315) records in `report.json` why no AI review ran, as a top-level `reviewStatus: { state: 'not-run', reason, recordedAt }`, and writes `report.html` again; it builds no pack and prints the path of `report.html`. The skill writes it: `unattended` when no person can answer (CI, a scheduled or headless run), `declined` when a person was asked and said no or did not answer. The CLI never detects CI. It exits 2 with `--not-run "<x>": accepted reasons: unattended, declined` for another word, with `--not-run cannot be used with <flag>` (one line per flag) when combined with `--ingest`, `--judge-only`, `--variants`, `--max-pages`, `--widths`, `--no-spec-refresh` or `--tag`, and with `this run already has an AI page review; --not-run records nothing` on a run whose `review` is a page review (`kind: pages`, or a review stored before 0.3.0); a `judge-only` review does not refuse it. A full `--ingest` removes `reviewStatus` and a judge-only ingest keeps it. A run that nobody recorded a status for has neither `review` nor `reviewStatus`: the report cannot know why, and says so (D315).
- The pack is written from the redacted `report.json`; the page text was redacted when it was saved. Screenshots are the viewport the run captured, never a full page.
- Exit 0 when the pack was written (or the answer was attached). 2 for an unknown flag, a bad `--max-pages`, `--widths` or `--variants` (every bad value is named, one `error:` line each), `--judge-only` or `--ingest` combined with a flag it refuses (`--variants` included) (one `error:` line per flag), no run, a run directory whose path holds a control character, a run without `report.json` or with one that is not a version 1 report, a run with no page that has a screenshot (a full pack), `--judge-only` with `nothing to judge: ...`, and, for `--ingest`, an answer that is not accepted (the answer file unreadable or not valid JSON, a schema or run problem, `judgments` with no `pack.json` of the run, a `pack.json` that cannot be read, non-empty `findings` after a `--judge-only` pack).
- `--tag <tag>` (repeatable, D334; the pack path only) builds a pack of the specs that carry a tag (any of several, as `run --tag`): the routes of those specs, chosen **before** `--max-pages` cuts the list, their invariants to judge, and only those specs offered for refresh. Every other route of the run is listed as left out (`leftOutRoutes`, and `leftOut` in the stored coverage), so the review never reads as a review of the whole run. It needs the project's specs and exits 2 with `--tag needs the specs of the project, and none could be loaded` when none could be loaded, with a value that is not a tag, or a tag no spec carries (`--tag "nope" matches no spec. Tags in use: a, b`). It exits 2 with `--tag cannot be used with --ingest` and `--not-run cannot be used with --tag`; `--judge-only` takes it. See [specs.md](specs.md#refreshing-specs).
- `--no-spec-refresh` (D332) makes the pack offer no spec to refresh: `pack.json` has `refreshable: []` and `pack.md` has no "Specs you may refresh" section, so an answer that still carries `specUpdates` exits 2 with `specUpdates: this pack offers no specs to refresh`. It is how a user's "no spec changes" is enforced by the CLI and not only by the skill's words. It exits 2 with `--no-spec-refresh cannot be used with --ingest`, or with `--not-run cannot be used with --no-spec-refresh` when combined with `--not-run`. `--judge-only` and a crawl offer no spec either. See [review.md](review.md#spec-updates).
- `--ingest <file>` attaches the answer an agent wrote (the file `pack.md` names, `<run dir>/review/answer.json`; a relative path is read from the working directory, or `--cwd`) to the run's report instead of writing a pack. It does no browser run, no network call and no model call:
  - The answer is checked against the schema in `findings.schema.json` and against the run: every `route` must be a route of a page pass of the run, and a `viewport` must be a width of the run. Every problem is listed, one line each, with its JSON path (`findings[2].category: ...`; at most 50 lines, then `and N more`; a wrong `route` adds one first line, `routes of this run: ...`, with at most 20 routes, `and N more` or `none`), and the command exits 2 and writes nothing. Malformed JSON, an unreadable file and an answer that is not an object exit 2 too. For malformed JSON the message says the file is not valid JSON and, when the parser gives a position, where (`line 2, column 3`), never a snippet of the file. `reviewer` is required (`{}` is valid). The `judgments` of an answer are checked against `<run dir>/review/pack.json`: each `specId` must be a spec of the pack, each `index` in range, at most one verdict per (spec, index), and every invariant of the pack needs one (a missing one is `judgments: no verdict for spec <id> invariant <n>`; answer `unsure` with a reason when the evidence cannot settle it). An answer with a non-empty `judgments` array and no `pack.json` (or one that is not JSON) exits 2: `run "smokejumper review" for this run first: ...`; a `pack.json` that exists and cannot be read (a permission, a directory) exits 2 with `cannot read <file>: <cause>`, also for an answer without `judgments`. A pack with no invariants takes no judgments. After a `--judge-only` pack, the answer's `findings` must be `[]`.
  - The text of the answer is redacted like the findings of the report (user info in a URL, the value of a sensitive query parameter) before it is stored.
  - The answer may carry `appVersion` (D348, see [review.md](review.md#the-answer-format)): a full ingest stores it as `run.app` with source `ai` when the run has no version the code read, and removes an `ai` version when the answer has none; a version of any other source is never changed. A `--judge-only` pack refuses the key (exit 2, `appVersion: not accepted with a judge-only pack`), and a value with the shape of a secret is not kept (`warning: appVersion was not kept: it has the shape of a secret`).
  - The answer may carry `specUpdates` (D332, see [review.md](review.md#spec-updates)). They are checked with the rest, the errors of the review first and then the ones of `specUpdates` (`specUpdates[0].specId: ...`), against the specs listed in `<run dir>/review/pack.json` as `refreshable`; one bad line exits 2 and writes nothing, no spec file included. After the review is built and every file of the report can be written, the ingest refreshes the drafts the tool wrote and proposes the rest. A spec that cannot be refreshed is a line on stderr, never a failure of the review. The spec files are written before the page is rendered, so a failure of the render or of the write of the run's files (exit 2) leaves refreshed specs and no stored review: `stderr` then says `the review was not stored, but <n> spec file(s) already changed in your repository: <file>, ...`, and the same ingest run again stores the review (its specs say `already up to date`). `stdout` stays the path of `report.html`; `stderr` has one line per update (`spec <id>: refreshed <fields> (draft, <file>)`, `spec <id>: proposal ...`, `spec <id>: already up to date` or `spec <id>: not refreshed: <why>`) and, when a spec file changed, `<n> spec file(s) changed in your repository: <file>, ...`. `spec-proposals.json` is written in the run folder with the report, whenever the pack offered a spec; it keeps the proposals another command wrote into the run (the flows of the drafts of `run --changed`) and replaces those of an earlier review.
  - `report.json` gets a top-level `review` key (`reviewer`, `ingestedAt`, `findings` and, when the pack listed invariants, `judgments`, each with the `route` and the `invariant` text taken from `pack.json`; see [report-schema.md](report-schema.md)). Every other key is written back as it was, so `summary` (counts and `exitCode`), `findings` and the report's own `judgments` do not change. A second `--ingest` replaces the first review, with one exception: an ingest after a `--judge-only` pack keeps the `findings` of the review that was there (none: `[]`) and replaces only `judgments`; `reviewer` and `ingestedAt` are those of the new ingest. The files are written to a temporary file in the run directory and renamed (`report.html` first, `report.json` last), so a failed write never leaves a half-written `report.json`.
  - `report.html` is written again with an "AI review (advisory)" section in its Review tab, and with the network summary of the run and the reference ranges, purposes and gate line that the project's config and specs give (this imports the config, which runs it: see the trust note under [Run references](#run-references)). When the run has a `summary.md` (the PR comment body), one line is spliced into it right after the summary sentence, between `<!-- smokejumper:review:start -->` and `<!-- smokejumper:review:end -->` (for example `AI review (advisory): 25 routes in the pack, 4 suggestions`, see [review.md](review.md); D317), and every other byte of the file stays; a `summary.md` that is a symbolic link makes the command exit 2 with nothing written, and a run with no `summary.md` gets none. `junit.xml` is not touched: a review never gates and never changes an exit code. `--not-run` splices its line (`not run (...)`) into `summary.md` the same way.
  - It prints the absolute path of `report.html` on stdout (also with `--quiet`) and exits 0. With `--max-pages`, `--widths` or `--variants` it exits 2: they shape a pack, and `--ingest` writes none.

## spec

```text
Usage: smokejumper spec [options] [command]

show or accept the spec edits that a review proposed

Options:
  -h, --help                        display help for command

Commands:
  proposals [options] [run]         list the spec edits a review proposed, each
                                    as now and proposed, with the command that
                                    accepts it (never writes)
  accept [options] <run> <spec-id>  apply one proposed spec edit to the spec
                                    file, after the user said yes to what spec
                                    proposals showed
  help [command]                    display help for command
```

```text
Usage: smokejumper spec proposals [options] [run]

list the spec edits a review proposed, each as now and proposed, with the
command that accepts it (never writes)

Arguments:
  run         a run directory, a run id, <name>, <name>/<id>, or "latest"
              (default)

Options:
  --json      print the result as JSON on stdout
  -h, --help  display help for command
```

```text
Usage: smokejumper spec accept [options] <run> <spec-id>

apply one proposed spec edit to the spec file, after the user said yes to what
spec proposals showed

Arguments:
  run                  a run directory, a run id, <name>, <name>/<id>, or
                       "latest"
  spec-id              the spec whose proposal to apply

Options:
  --proposal <digest>  the digest of the proposal, as spec proposals prints it
                       (required)
  -h, --help           display help for command
```

Shows and applies the spec edits that a review proposed (D332, see [review.md](review.md#reading-and-accepting-a-proposal)): an edit of an approved spec, of a field of a draft that is yours, or of the `flows` of any spec. They read the run folder and the project's config and specs, and `accept` writes at most one spec file. They make no browser run, no network call and no model call, and no run, so they write no run log and print plain lines. `[run]` is a run reference ([Run references](#run-references)); the run must hold a `spec-proposals.json`. The config is found from `--cwd` and `--config` and is loaded, which runs it (see the trust note under [Run references](#run-references)); `proposals` of a run with no proposal needs no project.

- **`spec proposals [run] [--json]`** lists the proposals of the run (default `latest`), by spec id. Each starts with `spec <id> (<spec file>): <state> (<why>)`. `<state>` is read from the project now: `accepted` (the spec holds every proposed value), `pending` (the spec is the one the proposal was made against) or `stale` (neither, or the spec is gone). `<why>` is `approved spec`, `draft, <fields> marked as yours`, `draft, a flow changes; every flow change needs your yes`, `draft read signed in (the spec or the run signs in); its text may quote the account, so every change needs your yes` or `<status> spec; a change keeps a masked value, and accepting it writes the mask (REDACTED) in place of the real value` (the `why` of `--json` is `approved`, `yours`, `flows`, `auth` or `masked`; D355). A `pending` proposal lists each change as `now:` (the value the spec holds now, read from the project and not from the proposal file) and `proposed:` (a value of a spec is shown as inline code, whole: a list item and a flow step too) and ends with the line `accept: smokejumper spec accept <run> <id> --proposal <64 hex>`; a `stale` one says `the spec changed since this proposal; review again`. No proposal is `no proposals in this run` (exit 0). `--json` prints `{ source, stamp, proposals: [{ specId, relFile, status, why, yours?, state, digest, changes, acceptCommand? }] }`; `digest` is the sha256 of the specId, the `base` fingerprint, the changes and the stamp of the proposal, computed from the file at each call and never stored, and `acceptCommand` is there for `pending` only.
- **`spec accept <run> <spec-id> --proposal <digest>`** applies exactly that one proposal, in this order: no proposal for the id exits 2 and lists the ids that have one; a `--proposal` that is not the digest of the proposal now exits 2 (`the proposal changed since it was shown; run smokejumper spec proposals <run> again`), so what was shown is what is applied; the project's specs are loaded, and a spec that is gone exits 2; a spec that already holds every proposed value is `spec <id>: already applied` (exit 0, nothing written); a spec that is not the one the proposal was made against exits 2 (`spec <id> changed since the proposal was made; nothing was written. Review again.`); then the write, which prints `spec <id>: accepted (<spec file>)`. The file written is always the one `loadSpecs` returned for the id, never a name from the proposal file. Every field of the proposal is written, the legend and the `reviewed` stamp are added, the mark of a field that is yours stays `# from: you (accepted an AI proposal, <day>)` and any other becomes `# from: ai (<harness>, <day>, accepted)`, and `status` is never changed: an approved spec stays approved and a draft stays a draft. A spec file that is a link, a file that changed while it was written, or one that cannot be rewritten without losing text exits 2 with `spec <id>: not written: <why>`. `--proposal` is required: without it the command exits 2 and says where the digest is printed.
- There is no reject command and no memory of a rejection: a proposal that is not accepted is never applied, and the next review writes a new `spec-proposals.json`, in which the same proposal can stand again. A user who never wants a proposal for a spec builds the pack with `review --no-spec-refresh`.
- Exit 0, or 2 for an unknown subcommand or flag (the accepted ones are listed), no run, a run directory whose path holds a control character, a run without a readable `spec-proposals.json`, a project that cannot be loaded, and each refusal above.

## analyze

```text
Usage: smokejumper analyze [options] [run]

compute network and performance statistics for a run, compare them with an
earlier run, and write a pack for an agent to find anomalies

Arguments:
  run              a run directory, a run id, <name>, <name>/<id>, or "latest"
                   (default)

Options:
  --compare <run>  the run to compare with (default: the previous run of the
                   same group, else of the same command and base URL)
  --no-compare     do not compare with another run
  --print          print the flagged items, write stats.json and record the
                   counts in report.json, with no pack
  --ingest <file>  attach an agent's answer file to the run's report as an
                   advisory anomalies section (replaces an earlier one), instead
                   of computing statistics
  -h, --help       display help for command
```

Computes network and performance statistics for a run from its request logs and vitals, compares them with an earlier run, and writes a pack an agent's own model reads to look for anomalies. It reads files only: no browser, no network, no model call. It never changes a run's verdict: `junit.xml`, the exit code of the run and every key of `report.json` stay as they are (`--ingest` adds the key `analysis`, `--print` adds `analysisStats`). The statistics and flags are described in [analyze.md](analyze.md); the decisions are in [D269](DECISIONS.md) and [D318](DECISIONS.md).

- `[run]`: a run reference, resolved like the one of `review` (see [Run references](#run-references)). It needs the run's `report.json`. A run directory is input: a request log path of the report that is absolute, leaves the run directory or leads out of it by a symbolic link is never read.
- Order of work: flag conflicts (every one is named, one `error:` line each), the run, a run directory whose path holds a control character, `report.json`, the request logs, the compare run, the statistics, the files. Nothing is written when one of the steps before the files exits 2.
- The pages: one entry per page pass that has a request log. A pass that is left out is listed under `notAnalyzed` in `stats.json` with its reason (`not visited (skipped for the time budget)`, `no request log`, `unsafe path in report.json`, `request log path outside the run directory`, `request log not found`, `request log larger than 20 MB`, `request log could not be read`, `request log is not a JSON array`); the last four also print `warning: <route> at <width>: <path>: <reason>`, and a log with items that are not calls adds `warning: <route> at <width>: <n> entries of <path> were not read`. Flow passes are not analyzed. A log is read only up to 20 MB (by its size on disk, before reading). When no page is left, it exits 2: `error: no page pass with a request log to analyze in <dir>`, then one `  <route> at <width>: <reason>` line per page (at most 20, then `  and <n> more`).
- The compare run: `--compare <run>` names it (the same references as `[run]`); the same run as the analyzed one exits 2 (`error: --compare names the run being analyzed`), and a reference that cannot be resolved or a report that cannot be read exits 2 with `error: --compare: <cause>`. `--no-compare` leaves the comparison out. With neither, the run is compared with the newest earlier run of its group, else with the newest earlier run of the same command and base URL (a run id is earlier when it sorts before; a plan pack and a run with no pages never count). The pick is the one the report and the `compare:` line use (one bounded scan: up to 60 run folders older than this run are opened, up to 20 matching runs are kept, at most 60 MB of `report.json` are read). A run directory typed from outside the runs directory has no id, so it is not compared unless `--compare` names a run. The reason there is no comparison is `compareNote` in `stats.json` and is printed.
- `--compare` with `--no-compare` exits 2: `error: --compare cannot be combined with --no-compare`, whichever comes first.
- Files, in `<run dir>/analysis/`: `stats.json` always; without `--print` also `pack.md` (the brief an agent follows), `pack.json` (the same data, for the ingest) and `anomalies.schema.json` (the JSON Schema of the answer). A second run on the same input writes the same bytes. `stats.json` and `pack.json` are written with 2-space indent and a final newline, after the text was redacted again (a URL's user info and sensitive query values).
- The report (only with `--print`): after `stats.json`, it records `analysisStats` (`{ computedAt, passes, flags }`, the two numbers it prints) in `<run dir>/report.json` and renders `report.html` again; every other key is written back as it was read, and `junit.xml`, `summary.md` and the exit code of the run are not touched (D318). Without `--print` it writes nothing outside `analysis/`.
- stdout is one line, also with `--quiet`: the absolute path of `pack.md`, or with `--print` the path of `stats.json`. `--print` prints the flagged items to stderr as a table (`ID`, `KIND`, `ROUTE`, `WIDTH`, `WHAT`), or `no flagged items in <n> page passes`, and does not read the specs for purposes.
- stderr: one line says what was compared (not with `--quiet`): `compared with <ref> (the previous run of group <name>)`, `compared with <ref> (the previous <command> of <baseURL>)`, `compared with <ref> (--compare)`, or `not compared: <reason>`. Warnings are `warning: <text>`; every value is one line of plain text.
- Purposes (without `--print`): the pack holds each route's `purpose` from the specs of the project, read through the config found from `--cwd` and `--config`. No config is no purposes and no warning. A config or spec folder that fails prints `warning: purposes left out of the pack: <cause>`, and spec files that are invalid print `warning: <n> spec file(s) in <specsDir> are invalid and were not read: their purposes are not in the pack`; the pack is still written.
- Exit 0 when the files were written (or the answer was attached). 2 for an unknown flag, a conflicting pair of flags, no run, a run directory whose path holds a control character, a run without `report.json` or with one that is not a version 1 report, no page to analyze, a `--compare` that is not accepted, and, for `--ingest`, an answer that is not accepted.
- `--ingest <file>` attaches the answer an agent wrote (the file `pack.md` names, `<run dir>/analysis/answer.json`; a relative path is read from the working directory, or `--cwd`) to the run's report instead of computing statistics. It does no browser run, no network call and no model call:
  - It needs the pack of this run. Without `<run dir>/analysis/pack.json` it exits 2: `error: run "smokejumper analyze" for this run first: <run dir>/analysis has no pack.json`; a `pack.json` that is not a pack: `error: <run dir>/analysis/pack.json is not an analysis pack; run "smokejumper analyze" for this run again`; one that exists and cannot be read: `error: cannot read <file>: <cause>`.
  - The answer is redacted first (user info in a URL, the value of a sensitive query parameter), then checked against the schema in `anomalies.schema.json` and against the run: each `route` must be a route of a page pass of the run, each `viewport` a width of the run, and each `cites` entry a flag id or a file that `pack.json` lists (`citable`, as the agent was shown it, not the run directory as it is now). Every problem is listed, one line each, with its JSON path (`anomalies[2].cites[0]: ...`; at most 50 lines, then `  and <n> more`), under `error: <file> is not a valid analysis answer:`. The command exits 2 and writes nothing. An unreadable answer (`error: cannot read <file>: <cause>`) and one that is not JSON (`error: <file> is not valid JSON`, with the line and column when the parser gives one, never a snippet of the file) exit 2 too. See [analyze.md](analyze.md#the-answer-format).
  - `report.json` gets a top-level `analysis` key (`reviewer`, `ingestedAt`, `compare`, `anomalies`; see [report-schema.md](report-schema.md)): `compare` is the compare run recorded in the pack (`null` when there was none) and the anomalies are stored by severity (`high`, `medium`, `low`), then in the order of the answer. Every other key is written back as it was, so `summary` (counts and `exitCode`), `findings` and an earlier `review` do not change. A second `--ingest` replaces the first analysis.
  - Three files are written, each to a temporary file in the run directory that is then renamed, `report.json` last, so a failed write never leaves a half-written `report.json`: `summary.md` (the block `<!-- smokejumper:anomalies -->` ... `<!-- /smokejumper:anomalies -->` replaces the earlier one, else goes before the footer line; every other byte of the file, such as a draft's text, stays), `report.html` (rendered again with an "Anomalies (advisory)" section in its Anomalies tab, and with the network summary of the run and the reference ranges, purposes and gate line that the project's config and specs give; this imports the config, which runs it: see the trust note under [Run references](#run-references)) and `report.json`. A run with no `summary.md` gets `warning: no summary.md in <run dir>: the anomalies were added to report.json and report.html only`, and no `summary.md` is created. `junit.xml` is never opened and the exit code of the run does not change: an analysis never gates.
  - `--ingest` with `--print`, `--compare` or `--no-compare` exits 2, one line per flag typed: `error: --ingest cannot be combined with <flag>: it attaches an answer, it does not compute statistics`.
  - It prints the absolute path of `report.html` on stdout (also with `--quiet`) and exits 0.

## compare

```text
Usage: smokejumper compare [options] [run]

compare a run with an earlier one, print what is new, fixed and slower, and draw
the report again with that comparison first

Arguments:
  run           a run directory, a run id, <name>, <name>/<id>, or "latest"
                (default)

Options:
  --with <run>  the run to compare with (default: the one the report would
                pick); the older of the two is always "then"
  --json        print the comparison as JSON on stdout
  -h, --help    display help for command
```

Compares a run with an earlier one by problems (findings with the same `groupKey` are one problem), prints the result, keeps the choice, and draws `report.html` again with that comparison first. It reads files only: no browser, no network, no model call. It never gates: the exit code is 0 whatever the result, and `report.json`, `junit.xml` and the verdict of the run are not touched.

- `[run]` and `--with <run>` are run references (see [Run references](#run-references)); the default for `[run]` is the latest run. Without `--with`, the older run is the one the report would pick: the newest earlier run of the group, else of the same command and base URL (the pick of [analyze](#analyze)). With `--with`, any past run in the runs directory is allowed. Of the two runs the older one is always "then", whichever flag names it.
- A finding is called fixed only when this run looked for it: the check ran, on the same screen sizes, on a page that loaded, and the run was not cut short. What this run did not look for is listed as not compared or not checked, never as fixed. The rule is in [analyze.md](analyze.md#comparing-runs).
- stdout: the first line `compare: <now> (now) with <then> (then), <how>`, then the lists (`new:`, `fixed:`, `fails the run now, and did not then:`, `still there:`, `not checked in this run:`, `not compared:`, `not seen before:`, `slower:`, `faster:`, `settings that differ:`, `note:`; at most 5 rows each, then `and <n> more`), and the last line `report: <path of report.html>`. Every value from a report is one line of plain text.
- `--json`: stdout is one JSON value, `{ now, then, persisted, comparison }`, and the `report:` line goes to stderr.
- Files, in the folder of the newer run: `compare.json` (`{ "schemaVersion": 1, "with": "<ref>" }`, only a place in the runs directory), then `report.html` and its shareable copies, drawn again through the safe writers of the run folder. A later `review --ingest` or `analyze` that draws the page again keeps this choice. When the chosen run is gone, the page falls back to the default pick and prints one `warning:` line. When either run is a folder outside the runs directory, the page is drawn once and the choice is not kept (`warning: <path> is outside the runs directory, so the choice was not kept in compare.json; ...`).
- Exit 0, or 2 for an unknown flag, a run that cannot be found or read (`--with: ` is put before the cause for the second run), the same run twice, and no earlier run to compare with (`error: no earlier run to compare with; name one with --with <run>`).

## history

```text
Usage: smokejumper history [options]

list the runs of the latest run's group (or site) over time, or one route with
LCP, CLS, INP and transfer per screen size

Options:
  --route <route>  show LCP, CLS, INP and the transfer of this route for each
                   screen size, run by run
  --limit <n>      list at most this many runs, the latest included (default 20,
                   at most 200)
  --json           print the result as JSON on stdout
  -h, --help       display help for command
```

Lists the runs of the latest run's group (else of the same command and base URL) over time, oldest first, the latest marked. It reads files only and never gates. It uses the same bounded scan as the report: up to 3 run folders are opened for each run listed (at least 60), and at most 60 MB of `report.json` for each 20 runs; when the scan stops before the list is full, stderr says `note: older runs are left out; raise --limit (at most 200)`.

- Columns: `REF`, `STARTED`, `VERDICT`, `MUST`, `SHOULD`, `PAGES` and `MEDIAN LCP`. `--limit <n>` is a whole number from 1 to 200 (default 20); anything else exits 2.
- `--route <route>`: one block per screen size with the LCP, CLS, INP and transfer of that route in each run, oldest first. The transfer is the sum of that route's request logs only (a dash when a run has no log for it). A route that no run has exits 2 and lists the nearest ones (`error: route "/chekout" is in none of the 3 runs. Nearest: /checkout`).
- `--json`: `{ now, how, runs, cut }`, or with `--route` `{ now, how, route, points, cut }`.
- Exit 0, or 2 for an unknown flag, a `--limit` that is not accepted, no run and an unknown route.

## comment

```text
Usage: smokejumper comment [options]

create or update the smokejumper comment on a pull request from a report.json
(token from GITHUB_TOKEN)

Options:
  --report <file>      the report.json of a run
  --repo <owner/name>  repository (default: GITHUB_REPOSITORY)
  --pr <n>             pull request number (default: the GITHUB_EVENT_PATH
                       event)
  -h, --help           display help for command
```

Creates or updates the one smokejumper comment on a pull request, from a `report.json`. The planned GitHub Action (unreleased; see [action.md](action.md)) runs it after `run`. It has been tested against a fake GitHub API only, never against a real pull request (P10 (comment) in [decisions-pending.md](decisions-pending.md)), so treat it as experimental until the CI branch has run it on a real pull request.

- `--report <file>` (required): a `report.json`, relative to the working directory. It must match the report schema (`schemaVersion: 1`).
- The body starts with the marker `<!-- smokejumper:report -->`, then a PASS, FAIL or INCOMPLETE headline, the counts, and a table of the new findings (one row per defect, so a defect that repeats on several routes is one row marked `seen on N routes` with a folded route list; gating first, at most 20 rows). Flows, judgments, impact, new routes and warnings get their own sections when the report has them. Every value is escaped and cut at 140 characters, and the body is capped below GitHub's limit (60,000 characters): whole blocks are kept and the rest is replaced by a truncation note, so a draft's collapsed block is never cut open. The report is redacted before it is rendered, so a secret that a hand-edited `report.json`, or one written before its shape was known, holds is not posted (D373). When `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY` and `GITHUB_RUN_ID` are set, it links the workflow run.
- Drafts of new routes: when the report lists `drafts`, each draft's text is read from the report's own directory (`drafts[].file` is relative to it) and shown in a collapsed block. A path that leaves that directory (`..`, an absolute path, a symlink that points out of it) is never read, and a draft that cannot be read, is not a regular file (a directory, or the report directory itself) or is larger than 262144 bytes is skipped; stderr gets `warning: skipped the draft for <route> (<file>): <why>` and the comment is still posted, without the text: in its place the comment says `The draft text is not shown here. Draft it again with smokejumper plan <route> (the spec goes in <specsDir>/).` A shown draft is cut at 8000 characters (at a line end) with a line that says the full file is in the run artifact, and is followed by the adopt line. The adopt line names the whole route, so the copied command runs, and the config's `specsDir` (read from the working directory, or `--config`; an invalid config exits 2); it is `smokejumper/specs/` without one. Reading `specsDir` loads the config, and loading a config runs it, so run `comment` only where the repository's code is trusted: never in a privileged job (one that holds a write token) that has checked out a pull request from a fork. See [DECISIONS.md D164](DECISIONS.md).
- The repository is `--repo`, else `GITHUB_REPOSITORY`. The pull request is `--pr`, else `pull_request.number` (or `issue.number`) from the event file at `GITHUB_EVENT_PATH`.
- The token is `GITHUB_TOKEN` and needs the `pull-requests: write` permission. The API is `GITHUB_API_URL` when set, else `https://api.github.com`; it must be an `https:` URL (`http:` only for `localhost`, `127.x.x.x` or `[::1]`), because the token goes with every request.
- It lists the pull request's comments, edits the first one that starts with the marker and was written by the token's own login, or creates one. A comment that quotes the marker later in its text, or that another user wrote, is never edited. The login is the one `GET /user` names (a personal access token); when GitHub answers that call with 403, as it does for the Actions `GITHUB_TOKEN`, it is `github-actions[bot]`. Any other failure of that call (401, 404, a 5xx after the retries) fails `comment`, since it says nothing about whose token this is and a guess could post a duplicate. A GitHub App installation token posts under its own bot name, so it gets a new comment on every run. stdout gets `created comment <id>` or `updated comment <id>`.
- A 429, 502, 503 or 504 answer is retried twice (after 1 s and 2 s, or the `Retry-After` it sends, up to 30 s) before it counts as a GitHub error.
- Exit 0; 2 for bad input, a report that does not match the schema, a missing repository, pull request number or token, or a GitHub error. A 401, 403 or 404 answer comes with a hint (on a pull request from a fork, the token is read-only).

## skills

```text
Usage: smokejumper skills [options] [command]

install the bundled agent skills into a project, or check the installed copies

Options:
  -h, --help         display help for command

Commands:
  install [options]  copy the bundled skills into .claude/skills and
                     .agents/skills (never overwrites a file you edited)
  status [options]   compare each installed skill with the bundled one: current,
                     outdated, modified or missing
  help [command]     display help for command
```

```text
Usage: smokejumper skills install [options]

copy the bundled skills into .claude/skills and .agents/skills (never overwrites
a file you edited)

Options:
  --agent <name>  the agents to install for: claude, agents or all (default:
                  "all")
  --global        install into the home directory (~/.claude/skills,
                  ~/.agents/skills), not the project
  --force         replace installed files that differ from the bundled ones
  --dry-run       print what would be written and write nothing
  -h, --help      display help for command
```

```text
Usage: smokejumper skills status [options]

compare each installed skill with the bundled one: current, outdated, modified
or missing

Options:
  --json      print the result as JSON on stdout
  -h, --help  display help for command
```

Puts the agent skills that ship in the package into your project, or reports whether the installed copies are the bundled ones. It reads and writes files only: no browser, no network, no model call. `install` and `status` are subcommands; `npx smokejumper skills` alone prints the group help and exits 0.

- **Source.** The `skills/` folder of the installed package (`<package>/skills`): every folder in it that holds a `SKILL.md` is one skill, and its whole tree is copied, so `references/` comes along. A package with no skill folder exits 2 (`error: no bundled skills at <folder>`).
- **Targets.** `--agent all` (the default) writes each skill into `.agents/skills/<skill>` (the folder Codex, Cursor and other agents read) and `.claude/skills/<skill>` (Claude Code), in that order. `--agent agents` or `--agent claude` writes one of them; any other value exits 2 and lists the three. With `--global` the folders are `~/.agents/skills` and `~/.claude/skills` under the home directory (`HOME`, or `USERPROFILE` on Windows; the environment only, so a missing variable exits 2 with `error: --global needs the home directory, and HOME is not set`).
- **Project root.** Without `--global`, the root is the nearest folder at or above the working directory (`--cwd`, else the current directory) that holds a `.git` entry, found by walking up with no git process. Outside any repository it is the working directory itself. So running from `apps/web` still installs at the repository root. `--config` is ignored.
- **One line per skill and agent folder** on stdout, with the path relative to the root and `/` separators (absolute with `--global`):

  ```text
  installed .agents/skills/smokejumper
  updated .claude/skills/smokejumper
  unchanged .claude/skills/smokejumper
  skipped .claude/skills/smokejumper (modified; --force to replace): SKILL.md, references/review.md
  skipped .claude/skills/smokejumper (a link to another folder; not written)
  obsolete .claude/skills/smokejumper-review (merged into smokejumper; delete it yourself)
  ```

  `installed`: the folder did not exist. `updated`: it held an older copy that you had not edited, or missing files, and now matches. `unchanged`: it already holds the bundled files (a Windows checkout with CRLF line endings counts as the same). `skipped (modified)`: a file differs from the bundled one, and the folder is not an untouched copy that `install` wrote earlier; nothing is written, and the differing files are listed. `--force` replaces them. `skipped (a link ...)`: the folder is a link to another folder (pnpm links skills this way); it is never written through, `--force` included, and a link whose target already holds the bundled files reads `unchanged`. A plain file where the folder belongs reads `skipped ... (not a folder; not written)`. `obsolete` lines come last: the folder `smokejumper-review` of 0.1.0 is now part of `smokejumper`; it is named and never deleted. Every line above exits 0.
- `npx smokejumper skills install --dry-run` prints the same lines, with `would install` for `installed` and `would update` for `updated`, and writes nothing.
- **The marker file.** Each installed skill folder gets `.smokejumper-skill.json`, `{ "version": "<package version>", "sha256": "<hash>", "files": ["<path>", ...] }`, where `files` lists the bundled files of that version and the hash covers exactly those. `install` and `status` compare the installed files with the bundled ones; when they differ, an installed folder whose listed files still hash to the marker's value is an untouched older copy and is updated (files of the old release that the new one dropped are deleted), and any other difference is your edit and is kept. Files of your own in the folder (notes, a `.DS_Store`) are not listed, never make a copy `modified`, and are never deleted. A marker without `files` (an earlier build wrote it) is read as covering the whole folder. A folder without a marker that holds the `SKILL.md` of 0.1.0 byte for byte (the copy the 0.1.0 README told you to make by hand) is read as an untouched older copy: `status` says `outdated (0.1.0 < ...)` and `install` updates it. Any other folder without a marker (a copy made by hand, or a 0.1.0 copy you edited) that differs from the bundled files is `modified`: `npx smokejumper skills install --force` is how you replace it. A marker that is not valid JSON counts as no marker.
- **Links inside the skill folder** (D272 part 4). A file or a folder of the skill that is a symbolic link (the skill's `SKILL.md` or `references/` linked to a clone) makes the copy `modified`: it is never read as an untouched older copy, and `install` skips it without `--force` and lists the linked paths and the differing files under `modified`, so the list can name a file you never edited. `status` reports `modified` for a linked bundled file or marker. A copy whose bytes already equal the bundled ones stays `unchanged`. `--force` unlinks the link itself and writes a real file in its place; for a folder link it makes a real folder that holds only the bundled files, and the linked folder and the files in it are left alone. Three limits: a hard link is not detected, so an untouched older copy whose file is a hard link to another file is updated through the link; a link above `<agent folder>/<skill>` (`.claude/skills` itself linked to a dotfiles folder) is followed on purpose; and `install` unlinks and then writes by path, so a link planted in that moment is followed (it needs a writer in your skill folder while the command runs).
- **`status`** lists, for each skill and agent folder of the project root, `current`, `outdated`, `modified` or `missing`, then the `obsolete` lines. `outdated` is an untouched older copy and carries a detail: `outdated .claude/skills/smokejumper (0.2.0 < 0.3.0)` (the installed version is lower), `(0.3.0, another build)` (the same version, other files) or `(0.4.0 != 0.3.0)` (the installed version is higher or not a version number). A skill folder in the home directory is listed too, with its absolute path, only when it exists. `status` exits 0 for every state; read the lines, or `--json`.
- `status --json` prints one JSON document and nothing else on stdout: `version` is the bundled version, `skills` has one entry per row, `obsolete` lists the paths:

  ```json
  { "version": "0.3.0", "skills": [{ "skill": "smokejumper", "agent": "agents", "scope": "project", "path": ".agents/skills/smokejumper", "state": "missing", "installedVersion": null }], "obsolete": [] }
  ```

  `scope` is `project` or `home` (a `home` path is absolute), `agent` is `agents` or `claude`, `installedVersion` is the version in the marker file or `null`.
- Exit 0 whatever the states, 2 for an unknown `--agent`, a working directory that does not exist or is not a directory, a package with no skills, `--global` with no home directory, or a file that cannot be written (`error: <cause>`). A skill that was skipped is not an error.

## Outputs

`run` and `crawl` write a run directory and close with a summary on stderr (`baseline` writes the run directory and prints its own one line). On a terminal (the rich layout) the summary is a box:

```text
╭────────────────────────────────────────────────────────────────────────────╮
│ FAIL  exit 1                                                               │
│ 14 routes at 3 screen sizes = 42 checks, plus 2 user journeys              │
│ Must fix 7   Should fix 1   1 suppressed, 0 baseline                       │
│ Fix first                                                                  │
│   1. [critical] a11y /cart@375,768,1440: Images must have alternative text │
│   2. [high] overflow /products@375: Text is clipped horizontally           │
│   3. [high] failed-requests /pay@1440: Request failed with 500             │
│   … and 4 more                                                             │
│ Slowest pages                                                              │
│   /cart@375  4.8s                                                          │
│   /products@1440  3.1s                                                     │
│   /pay@375  2.6s                                                           │
│ commit a1b2c3d on main  dirty: 3 files not committed                       │
│ app 2.4.1 (package.json)                                                   │
│ 2 warnings (see the report, or use --verbose)                              │
│ open /app/.smokejumper/runs/20261203-153012-a1b2/report.html               │
│ copy /app/.smokejumper/runs/20261203-153012-a1b2/smokejumper-20261203-153… │
╰────────────────────────────────────────────────────────────────────────────╯
shareable copy: /app/.smokejumper/runs/20261203-153012-a1b2/smokejumper-20261203-153012-a1b2.html
report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html
```

The box is as wide as the terminal up to 100 columns, and every line is cut to it with `…`. It holds the verdict (`PASS  exit 0`, `FAIL  exit 1` or `INCOMPLETE  exit 3`, in green, red or yellow), the count phrase described below, `Must fix` (findings that fail the run; a suppressed finding is not counted) and `Should fix` (findings that do not fail the run and are critical, high or medium; a suppressed one is not counted) with the number of suppressed and baseline findings, the `INCOMPLETE:` and flaky lines described below, the first 3 findings that fail the run under `Fix first` (`… and <n> more` for the rest), the 3 page passes that took longest under `Slowest pages`, the commit (with `dirty: <n> files not committed`, or `uncommitted changes not checked` when git was too slow to say) and the app version when the report has them, and the number of warnings. With `--verbose` the warnings follow the box, one per line, and the box says `(listed below)`. The `open` line is a link that opens the report in terminals that support links (the shown path is cut to the box, the link goes to the whole path); with a shareable copy a `copy` line follows it. After the box, outside it and with no colour or escape sequence, `shareable copy: <path>` (when there is one) and always last `report: <path>`, the same line the plain layout prints. A pipe, `CI`, `SMOKEJUMPER_PLAIN=1`, `--json`, `--quiet` and a terminal under 40 columns or 8 rows get the plain block instead, which is what the rest of this section describes:

```text
smokejumper FAIL (exit 1): 14 routes at 3 screen sizes = 42 checks, plus 2 user journeys; 9 findings (7 fail the run, 1 suppressed, 0 baseline)
  [high] overflow /products@375: Text is clipped horizontally by ...
shareable copy: /app/.smokejumper/runs/20261203-153012-a1b2/smokejumper-20261203-153012-a1b2.html
report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html
```

The `shareable copy:` line is the line before `report:`, which stays last (the skill reads it); a dirty working tree puts its `dirty:` line before both. With `--quiet` the output is the verdict line and `report:` (the copy is still written). A `--changed` run that finds no affected spec prints its own two lines and names only `report:`; its run folder still gets the copy.

The verdict is PASS (exit 0), FAIL (exit 1) or INCOMPLETE (exit 3: the budget ran out, a check threw, or a flow of an approved spec needs a model or a cached action, and nothing gates). An INCOMPLETE verdict is followed by a line `INCOMPLETE: <reasons>` (for example `INCOMPLETE: 2 page passes skipped for the time budget; a check did not finish on 1 page pass`, or `INCOMPLETE: the budget ran out`), and a line `INCOMPLETE: N flow(s) need a model or a cached action` when flows need one; both are printed when both apply, also with `--quiet`. A line `N flow(s) passed only on a retry (flaky)` follows when a flow passed on its second attempt. The first phrase counts the run one way everywhere (D310): routes (distinct route patterns), the URLs behind them in brackets when there are more URLs than routes (`4 routes (212 URLs)`), the screen sizes (viewports) used, the checks (one page load at one screen size; a pass skipped for the time budget is not a check) and the user journeys (flow passes). It says `= N checks` only when every route was checked at every screen size, and `, N checks` otherwise. A run with no check and no journey prints `0 routes checked`. `7 fail the run` counts findings that fail the run, not groups of findings. The same phrase is on the partial-report line (`partial report (<phrase> before the run stopped)`) and in `summary.md`. Up to 10 gating findings are listed, then the number of warnings. With `--json`, `run` and `crawl` also print the report JSON on stdout, so `npx smokejumper run --json > report.json` keeps the log readable.

A run reads the git state of the project folder once, after the base URL answered and before anything is written (D346): the commit, the branch, and how many files are not committed (modified, staged and untracked; untracked files in the run folder and the action cache are not counted, but an edit of a committed cache file is: the cache is committed, and an edited entry changes what a run replays). The result is `run.git` in `report.json` (see [report-schema.md](report-schema.md)). When files are not committed and not `--quiet`, stderr says `warning: 3 files are not committed; the report is marked dirty` (`1 file is not committed; ...` for one) before the run starts, with `--changed` too, and the verdict block gets one line just before the `shareable copy:` and `report:` lines: `  dirty: 3 files are not committed (commit a1b2c3d on main)` (`(commit a1b2c3d, detached)` with no branch). Neither is a report warning, neither stops the run, and neither changes the exit code: a working tree with changes in it is the normal state while you work on a change. A project that is no git work tree, or has no commit yet, or where git does not answer in 2 seconds, gets no line and `run.git: null` with a `run.gitReason`; when only the count of changed files takes longer than 5 seconds, the report keeps the commit and the branch, has `dirty: null` and a `gitReason` (`timeout` or `error`), and the plain output has no line at all. The same holds when the index hides an edit from git: a tracked file marked `assume-unchanged` or `skip-worktree` (`git update-index`; `core.ignoreStat` marks every file git adds) is not looked at by `git status`, so an edit of it, and a deletion of it, read as a clean tree: the run cannot say whether it is clean, and records `dirty: null` with `gitReason: "index-flags"`. Git runs no filter for smokejumper (see below), so it reads a file a filter covers raw. A git-lfs file (its `.gitattributes` says `filter=lfs`) that reads modified in the work tree only is not compared: the raw bytes match what git stored only by chance. When every modified file is such a file (a fresh git-lfs checkout reads this way), the report has `dirty: null` with `gitReason: "filters"`, and stderr says `warning: 2 files use git-lfs (filter=lfs) and were not compared; the report does not say whether the work tree is dirty`; when other files are modified too, the report is `dirty: true` with only those counted, and the warning line ends `; 2 files use git-lfs (filter=lfs) and were not compared`. Either way `run.git.notCompared` in `report.json` keeps the count, also with `--quiet`, which drops the line. A file of any other filter that reads modified counts as a change, so a filter a repository names can only make the count larger. A staged change of a git-lfs file, its deletion and a new untracked one are counted, and so are a link and a submodule, which git never sends through a filter. Only a skip-worktree entry whose file is gone, in a sparse checkout (`core.sparseCheckout` is true), does not count: git itself removes those files. A submodule counts by the commit it is at: a bump you have staged, or a submodule checked out at another commit than the repository records, reads as a changed file; an edit inside a submodule's own folder does not (git is not started in it). A crawl of another site than the project's `baseURL`, and a crawl with no config file, read no git and record no `run.git`: the folder's commit and branch are not theirs. Every command that starts git starts it by the absolute path of the `git` it finds in an absolute entry of your `PATH`, never by the bare name: the read of a run, the `.gitignore` check of `auth`, and the changed-file and file lists behind `run --changed`, `impact` and `routes`. A bare name would be looked up in the project folder too, so git is resolved once to an absolute path, never from the current folder or the project folder: a program named `git` that a cloned project holds is not run through an empty or `.` entry of `PATH`. `PATH` and `GIT_EXEC_PATH` are yours, and are trusted like you: whoever can put a program in an entry of your `PATH` can put `node` or `smokejumper` there too. (Git also gets a `PATH` without the empty and relative entries and, as a precaution, without the entries inside the work tree, such as its `node_modules/.bin`, so a git installed there is not found; this is not a boundary.) With no git in an absolute entry, the read of a run records `gitReason: "no-git"`, `impact` and `run --changed` escalate on a git error (every spec is affected), and `routes` lists the files of the folder without git. The git of a run, of `run --changed`, of `impact` and of `routes` starts with no command that a git config names (no file system monitor, no hook, no pager, no transport, and no filter of any config, your own global one included: git-lfs's program would be looked up on `PATH`, and git-lfs runs commands of its own that the repository's config names; the check of `auth` turns off the file system monitor, the one it could meet), and all of them ignore `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG*`, `GIT_LITERAL_PATHSPECS`, `GIT_ALLOW_PROTOCOL` and the other variables of your shell that point git at a repository or change how it reads a path or what it may contact; they honour `GIT_CEILING_DIRECTORIES`. The `HEAD` of the working tree is read, also with `--changed --head <ref>`.

`summary.md` and the pull request comment of `smokejumper comment` say the commit, the dirty state and the app version in one line right after the summary sentence (and after the AI review line, when there is one), only when the report has `run.git` as an object or `run.app`: ``Commit `a1b2c3d` on `main`.``, ``Commit `a1b2c3d` on `main`, **dirty: 3 files were not committed**.`` (`1 file was not committed`), ``Commit `a1b2c3d` (detached).``, ``Commit `a1b2c3d` on `main` (uncommitted changes were not checked).`` when the dirty read failed, then ``App version `1.4.2` (from package.json).`` (a version the AI review read from the page says ``(read from the page by the AI review, not verified)``). When `run.git.notCompared` is set (git-lfs files that read modified and were not counted), the dirty line ends with `, and 2 git-lfs files were not compared` (`1 git-lfs file was not compared`), and the not-checked line reads ``(uncommitted changes were not checked: 4 git-lfs files were not compared)``. The commit is its first 7 characters. The commit, the branch and the version are each written as one inline code span, so a branch name or a version with a backtick, a link or an `@` in it stays literal text in the comment. A report with `run.git: null` and no `run.app` gets no such line, and its `summary.md` is the same as before.

## The run directory

Each run gets `<runsDir>/<run id>/`, by default `.smokejumper/runs/<run id>/`. The run id is the UTC start time, the short name of the computer, and 4 random hex characters: `YYYYMMDD-HHMMSS-<computer>-xxxx`, for example `20261219-221500-dev-macbook-pro-a1b2`. The computer part is the first part of the host name (before the first `.`), lowercase, every other character turned to `-`, cut at 20 characters, and it is left out (`YYYYMMDD-HHMMSS-xxxx`) with [`runIdHost: false`](config.md#runidhost) and in every run of 0.2. The time stays first, so ids order by time. A run made with `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) gets `<runsDir>/<name>/<run id>/` instead: the runs of one task are kept together, and a second run with the same name adds to the group and keeps the first. `<runsDir>/latest.txt` holds the latest run, as a path relative to `<runsDir>` written with `/`: a bare run id for an unnamed run, `<name>/<run id>` for a named one. Each group has its own `latest.txt` with the bare run id of its latest run. `report.json` records the name in `run.runName` (`null` for an unnamed run).

```text
.smokejumper/runs/
  latest.txt                      the latest run: a run id, or <name>/<run id> for a named run
  pr-42/                          a run group: --run-id pr-42
    latest.txt                    the latest run id of this group
    20261203-153545-c3d4/         a named run, with the files listed below
  20261203-153012-a1b2/           an unnamed run (the 0.1.0 layout)
    report.json                   the report (schema: docs/report-schema.md)
    report.html                   the report as one self-contained page: verdict, tabs, search, evidence
    smokejumper-<computer>-<run id>.html   the same page, for sharing (see below)
    screenshots/<key>.png         the viewport of each page pass
    screenshots/<key>-full.png    the whole page of each page pass, at most 12,000 px tall (`capture.fullPage`)
    screenshots/<id>@<width>.png  the element of a finding, plus 16 px
    screenshots/<spec id>-judge.png  the judge's page screenshot, for a spec with invariants and no model verdict (see judgeInputs)
    snapshots/<key>.yml           the text of a page pass (accessibility snapshot, redacted, at most 50,000 characters)
    snapshots/<spec id>-judge.yml the same for the judge's page (see judgeInputs)
    requests/<key>.json           every request of a page pass
    lighthouse/<key>.json         the Lighthouse result of a route, URLs redacted, with `--lighthouse` (the `<key>` of its `pages[].lighthouse.report`)
    traces/<key>.zip              a Playwright trace, for passes with a finding that is not suppressed
    junit.xml                     one testsuite per route, a failure per gating finding, an error for a page that did not load, a check that did not finish, a flow that never ran (its page did not load or landed elsewhere), a run that crashed, or a run that did not complete (exit 3: one `run` error that names the causes; skipped flows and page passes stay `skipped`)
    summary.md                    the pull request comment body (starts with the comment marker)
    llm.jsonl                     every model call, when a model was used (images as hashes)
    drafts/                       the draft specs of new routes, written by `run --changed`
    review/                       pack.md, pack.json and findings.schema.json, written by `smokejumper review`; the agent's `answer.json` goes here
    spec-proposals.json           the spec edits that a review answer proposed (an approved spec, a field of yours, a flow change), written by `smokejumper review --ingest` when the pack offered specs, and read by `smokejumper spec proposals` and `smokejumper spec accept` (D332)
    analysis/                     stats.json, pack.md, pack.json and anomalies.schema.json, written by `smokejumper analyze`; the agent's `answer.json` goes here
    plan/                         pack.md, pack.json, drafts.schema.json, <n>.png and <n>.yml, written by `smokejumper plan --pack` or `plan --refresh` (a run directory of its own, with no report; a refresh pack has `updates.schema.json` in place of `drafts.schema.json`); the agent's `answer.json` goes here, and `spec-proposals.json` of a refresh ingest goes beside `plan/`
```

- **The shareable copy.** `run`, `crawl` and `baseline` write the page twice, with the same bytes: `report.html` (the name the commands, the skill and the action use; `smokejumper report` opens it) and `smokejumper-<computer>-<run id>.html`, a file with the name of the computer, the date and time and the id, for sending to someone. The `<computer>` is the first part of the host name as above, cut at 63 characters (the longest label of a host name), so a short name appears twice in the file name (once in front, once inside the id); the domain part (`.local`, `.corp.example.test`) is left out. With `runIdHost: false`, or a host name with no letter or digit, the name is `smokejumper-<run id>.html`. A later `review --ingest`, `review --not-run`, `analyze --ingest` or `analyze --print` writes the new page to every shareable copy the run folder holds and to no other name: it never makes a copy that is not there and never reads the computer's name for a file of the run folder, so a review attached on another computer leaves no stale copy and no second one. A copy that is a symbolic link is never written through. The copy is the same page and its screenshots are files beside it: sent alone it shows every word and number and no image. To send the images too, send the copy and the `screenshots/` folder, never `traces/` and not the rest of the run folder: a trace holds the session cookie and the authorization headers of the test session, and whoever gets it can replay that session. The copy is the same page as `report.html`, with secrets redacted and nothing else: it is not made anonymous. For a signed-in run (`auth` in a spec, `crawl --auth`, `http.headers`, `SMOKEJUMPER_HEADERS`) it shows what the signed-in session saw (finding evidence, page text, URLs of signed-in pages, the AI review), which may include names, e-mail addresses and order numbers of that account, and the screenshots show the same. Read the page before you send it, and send it only to someone who may see that account's data. The command prints the same `shareable copy:` line for every run; the label does not mean the page is safe to send.
- `<key>` names a page pass: the route's slug and the width, such as `index@375` or `products-id@1440`. A URL with a query adds `-q` and 6 hex characters of its hash; a second URL of the same route (a crawl visiting `/products/1` and `/products/2`) adds `-v` and 6 hex characters, so no two passes share a file.
- `<id>` is the finding's id, the first 12 characters of its fingerprint.
- Each request log entry has `method`, `url`, `resourceType` and `phase`, and, when the request got that far, `status`, `failure`, `ms`, `transferBytes`, `bodyBytes`, `contentType`, `contentEncoding`, `cacheControl`, `fromCache`, `timing`, `initiatorType`, `renderBlocking` and `pendingMs`. `bodyBytes` is the encoded body size (what crossed the wire, before gzip or brotli is undone); `transferBytes` is the response header bytes plus `bodyBytes`. `timing` is `{ dnsMs, connectMs, ttfbMs, downloadMs }`, each a rounded number of milliseconds or `null` when Chromium did not measure that phase. Only three response headers are kept (`content-type`, `content-encoding`, `cache-control`), each with credentials redacted; `cookie`, `set-cookie` and `authorization` are never stored, and neither is any other header. `initiatorType`, `renderBlocking` and `fromCache` come from the browser's Resource Timing and exist for page passes only, never for a flows pass. The three headers are read when the response starts, so a response that has begun and never ends (an event stream) still has its `status` and `contentType`. `pendingMs` is set on a request that has neither finished nor failed when the pass ends: the milliseconds since it started. When the pass waited for open requests, only a request that was already open when that wait began gets one: a request that started during the wait is judged only if it finished. A request that never got a response (hung) keeps only the first fields and `pendingMs`; one that failed has `failure` and `ms`. A request that was answered and never finishes (a fire-and-forget `fetch` of a `no-store` response, a framework prefetch: the browser reports a request finished only once the page has read its body) has `status` and the headers and `pendingMs`, but `perf` does not call it hung or wait for it for more than a second after its answer. That has two blind spots, named because the browser gives no way to close them: a response whose body stalls after its headers (a stuck upstream behind a proxy that sends headers first) looks like an unread body, so `perf` reports nothing for it; and a body that ends more than a second after its headers, on a page whose idle wait timed out, is not timed when the log is read, so a 7 s or 12 s request of that shape can go unreported. Two limits: Playwright routing turns the HTTP cache off, so `fromCache` is always `false` when `http.headers` is set; and Resource Timing keeps 250 entries, so requests after the 250th have no `initiatorType`, `renderBlocking` or `fromCache`.
- Paths inside `report.json` (`evidence.screenshot`, `evidence.trace`, `evidence.requestLog`, `pages[].screenshot`, `pages[].screenshotFull`, `pages[].lighthouse.report`) are relative to the run directory, and `report.html` links them the same way. Every string of `report.json` longer than 10,000 characters is cut after redaction and ends with `…[+<n> characters #<hash>]` (so are the URL and header strings of the request logs); a reader that needs a long text, such as a very long URL, finds only its first 10,000 characters and the hash (see [report-schema.md](report-schema.md#migration-notes)). Open a trace with `npx playwright show-trace <run dir>/traces/<key>.zip`.
- `junit.xml` and `summary.md` are written by every `run`, `crawl` and `baseline`; `llm.jsonl` only when a model is called; `review/` only by `review`; `analysis/` only by `analyze`; `plan/` only by `plan --pack` and `plan --refresh`.
- `init` adds `**/.smokejumper/runs/` to `.gitignore`. Traces and screenshots hold what the test session saw, cookies included: use a test account.

### report.html

One self-contained file: one inline stylesheet, one inline script, no network at view time. It opens from disk (`file://`) or from a web server. The page was redesigned in 0.3; `report.json` did not change for it ([report-schema.md](report-schema.md)). Above the tabs, every tab shows the verdict stamp (PASS, FAIL or INCOMPLETE, with the exit code and the gating count) and a key to the marks: Must fix, Should fix, Worth a look, Ignored, and the AI mark. These four levels, the same words as the terminal box, `summary.md` and the pull request comment, sort every finding: Must fix is a gating finding (it fails the run), Should fix is not gating with severity critical, high or medium, Worth a look is low or info, and Ignored is suppressed. Each is a word, a shape and a colour together, never a colour alone. It has seven tabs:

- **Overview**: one block per question, in this order. The verdict sentence ("9 problems must be fixed; 2 routes could not be checked"), what the run covered (routes, screen sizes, checks), the speed line and the AI line. When the run was made on a git working tree with uncommitted changes, a mark beside the count says `dirty: N files were not committed when this run was made`; it is in the ordinary ink, never the Must fix or fail colour, so a green run of a dirty tree is still green. Then "Fix these first" (or "Suggestions" on a green run): up to four fixes, each with its level, the criticality chip of a high or low criticality route ([specs.md](specs.md#criticality)), a title, where it is and what to do; the order is severity, then the criticality of the route, then the number of routes it stands on. Then the problems counted by kind and by route; the secret callout when a key or token of a page could be read (it never fails the run, and on a green run it comes straight after the health block); what limited the run; whether an AI looked, with the date of the last AI refresh of the specs; and the run details: when, how long, the base URL, the mode, the screen sizes, the commit and branch (`git`), the uncommitted-changes row (`dirty`, or `uncommitted changes were not checked` when git did not answer in time), `not a git repository` when it was not one, the version of the app and where it came from, and the version of the tool that made the report.
- **Findings**: one card per defect (a group of findings with the same `groupKey`; every route it is on is in the card), under its level and its category, with a title, where it is, why it matters, what to do, a Copy button for each URL and its evidence links (`screenshot`, `full page`, `trace`, `requests`). The cards sort by level by default, and by route, screen size or check on request. Ignored findings sit in a closed fold.
- **Routes**: one row per route, the routes with a problem first, then the routes that could not be checked, then the clean routes in a fold. Inside each state a high criticality route comes first. A row has a mark for every screen size of the run, what the AI saw, the count of items, a thumbnail per width and a fold with the page load time and the spec's `summary`, `tags` and the date of its last AI refresh ([specs.md](specs.md#frontmatter-keys)). A button per tag filters the rows. Thumbnails are the run's own `screenshots/` files, linked by relative path; a click opens the full image.
- **Performance**: the perf audits (advisory), the budgets, the vitals per route and width, and the `Lighthouse (advisory)` panel when the run has one. A section "Since the previous run" says what changed since the run `analyze` would compare with (the previous run of the group, else of the same command and base URL; D337): how many pages both runs have, how many of them got slower or heavier than the limits `analyze` uses (LCP up by more than 30 percent and 300 ms, transfer up by more than 25 percent and 100 KB), how many pages are not in the earlier run and how many are not in this run (a run that did not visit every page, such as `run --changed` with two specs selected, has the rest of the earlier run in the second count), and one row for each page that got worse, at most 20, with the rest counted. A run with no measured page (nothing selected, every page skipped, no request log) gets one line saying so and no comparison. The comparison is made each time the page is rendered (by `run`, `crawl`, `baseline`, `review --ingest`, `review --not-run`, `analyze --print` and `analyze --ingest`), from the runs on disk at that moment, and opens at most 60 run folders older than this run (a folder whose `report.json` cannot be read counts), keeps at most 20 matching runs and reads at most 60 MB of `report.json` in all; in the earlier run it opens only the request logs of pages this run also has. A page rendered again after the earlier run was removed, or more than 60 run folders back, says that no earlier run was found (the sentence on the page still counts the 20 newest runs, and is out of date); a run folder outside the runs directory says so too, and an earlier run of the same group (or, for a run with no group, one with no group) whose `report.json` cannot be read is said in one line; an unreadable run of another group, or an unreadable plan pack, is not. None of these is an error and none changes the exit code. `report.json` holds nothing of it.
- **Network**: only the problems, one row each: a page pass with a failed call, a call judged slow, a slow request and a heavy page, from `requests/*.json` and the perf findings, with a totals line that says how much was fine. A run with no request logs says so, and a cell reads `not recorded`, never 0. The Performance tab's glossary of terms is on screen and is not printed.
- **Anomalies**: the `Anomalies (advisory)` section that `analyze --ingest` adds, or the way to get one.
- **Review**: the `AI review (advisory)` section that `review --ingest` adds, the judgments and the drafts that `run --changed` wrote for new routes, or the way to get a review.

Under the title the page shows the address that was scanned (large, a link when it is an http or https address, cut to two lines when it is very long, its full text in the title of the link) and one line of numbers: URLs visited, routes, screen sizes, checks, Must fix, Should fix, how long the run took and when it started (D380). Colour comes from one table of tokens, Day and Night. The page is Day, a light palette, whatever the computer prefers; the "Night mode" button in the header switches to Night and keeps the choice in the browser's local storage (a browser that refuses storage keeps the choice for that visit only), and a printed page is Day. The Must fix and the fail colours mark a gating finding and a FAIL verdict only: a PASS run shows nothing in them, not for a suggestion, a leaked secret or a dirty tree, which are advice. A browser tab shows a small parachute as its icon, an inline SVG (D319); a browser that does not draw an SVG tab icon shows its own default, and no PNG fallback is made. A report written by 0.2 opens in the same page, with what 0.2 did not record shown as not recorded.

- **Without script** every tab shows, one after the other, and the tab bar is a list of links to them. With script one tab shows at a time, the tabs are keyboard operable, a search box, filters and a sort select narrow and order the Findings cards, and a width select shows one width in the Findings cards, the Routes passes and thumbnails, the Vitals and the Network rows (the Overview, the Routes counts, the audits and the budgets are not filtered by width). A click on a route in the Routes tab or the Overview metrics opens Findings filtered to it; a route with no finding is offered as `<route> (no findings)` and shows 0 rows, and the status line says `No finding is on <route>.`.
- **The address hash keeps the view**, so a link can be shared: `#findings` opens a tab, and `#findings?route=/checkout` opens it filtered. The keys are `q`, `w`, `route`, `sev`, `check`, `gate`, `level`, `cat`, `sup`, `sort`, `dir` and `tag` (`level` and `cat` have no control of their own; `tag` is the tag filter of Routes). A hash that names an element inside a tab opens that tab and scrolls to the element.
- **Reference ranges** are drawn from three sources only: a spec's `budgets`, `perf.heavyPageKb` of the config, and the Core Web Vitals "good" limits (LCP 2500 ms, CLS 0.1). A value above its range gets an `H` flag. A metric with no source has no range and no flag; a vital the page never reported reads `not measured`.
- **Content security policy.** A `<meta>` policy allows images from the page's own folder, from `file:` (so it opens from disk) and from `data:` (for the tab icon), and its one inline script (by its hash) and style. `isRunPath` keeps a link or an image inside the run folder. The page loads nothing from the network and runs nothing but its own script.
- The page is rendered from `report.json`, the request logs and the project's specs and `perf` settings (budgets, purposes and the gate line come from the config as it is when the page is written; see the trust note under [Run references](#run-references)). `report.json` has no new key for it ([report-schema.md](report-schema.md)).

### Run references

`report`, `review` and `analyze` take the same `[run]` argument (`analyze` also for its `--compare <run>`), read in this order (the first form that fits wins):

1. nothing, or `latest`: the run in `<runsDir>/latest.txt`; with no `latest.txt`, the newest run that has the file the command needs (`report.html` for `report`, `report.json` for `review` and `analyze`).
2. a run id, `20261213-101500-a1b2` or with a computer name `20261213-101500-dev-mbp-a1b2`: `<runsDir>/<id>` when that folder exists; otherwise the group that holds the id. An id found in two or more groups is an error that lists them: name one as `<name>/<id>`.
3. `<name>/<id>`: always looked up in `<runsDir>`, never in the working directory (write `./<name>/<id>` for a folder of the working directory).
4. a run name `<name>`: the run in `<runsDir>/<name>/latest.txt`, or the newest run of that group.
5. a run directory: `.`, `..`, an absolute path, or anything with a `/` in it that is none of the forms above. It is used where it is, relative to the working directory (`--cwd`), and must hold the file. The runs directory is not searched, and a typed directory may lie outside it (a downloaded CI artifact; D233).

Anything else (`Nope`, an empty string) is an unknown run.

- A looked-up run (every form but the last) never leaves `<runsDir>`: a run or group folder that is a symbolic link out of it is not listed, and is refused when named (`run "<ref>" leads outside the runs directory <runsDir> (a symbolic link); it was not read`). The folder is checked before anything under it is read.
- `latest.txt` is read as input. One written by 0.1.0 (a bare run id) and one with CRLF line ends work. One whose content is not `<id>` or `<name>/<id>` (`../x`, an absolute path) is refused with `<runsDir>/latest.txt does not name a run (expected <id> or <name>/<id>)`, and what it names is not read from outside `<runsDir>`.
- After `plan --pack --run-id <name>`, `<name>` names a run that has no report (a pack run has `plan/` and nothing else). `report` and `review` say `run "<name>/<id>" has no report.json. Most recent runs: ...` and list the runs that have one. They never fall back to an older run on their own.
- Other errors: `unknown run "<ref>" in <runsDir>. Most recent runs: ...` (the 5 newest runs that have the file, or `(none)`; also a `latest.txt` that names a run that is not there), `no runs found in <runsDir>. Run smokejumper crawl or run first.`, `no <file> in <dir>` (a typed directory without the file).
- A top-level folder of `<runsDir>` that a person renamed by hand (not of the id shape, such as `before-fix`) is a run group name, not a run: 0.1.0 found it by its name, 0.2.0 only when typed as a directory (`.smokejumper/runs/before-fix`).
- A group folder of 0.2 whose name has the shape of a run id with a computer name (a date, a time, a word and four hex characters, such as `20261219-221500-nightly-a1b2`) now reads as a run id, not as a group: `--run-id` and `SMOKEJUMPER_RUN_ID` refuse the name for a new run, and `runs` and `<name>/<id>` list the folder as a run. The folder is not deleted or renamed, and a run inside it is reached by its full path; rename the folder to keep using it as a group.
- **Trust: resolving a run loads the config, and loading a config runs it.** `runsDir` comes from `smokejumper.config.*`, so `report`, `runs`, `review` and `analyze` import that file from the working directory (or `--config`) to find the runs folder, even for a typed directory, where a config that cannot be loaded is then ignored. `comment` takes a report path and no run reference; it imports the config only when the report has drafts, to read `specsDir`. `review --ingest` and `analyze --ingest` import it as well, and use it a second time for the page they write again: its specs and `perf` settings give the Overview and Performance tabs their reference ranges, purposes and the gate line (D271 part 15). Run these commands only where the repository's code is trusted: never in a privileged job (one that holds a write token) that has checked out a pull request from a fork, the same rule as for `comment` ([DECISIONS.md D164](DECISIONS.md)). The facts come from the project as it is now, not as it was when the run was made.

## The run log

Eight commands write a log of what they did: `run`, `crawl`, `baseline`, `plan` (also `--pack` and `--ingest`), `review`, `analyze`, `auth from-chrome` and `auth login`. The others read a run or set a project up and write none (`init`, `impact`, `routes`, `report`, `runs`, `logs`, `comment`, `skills`; D344). Read them with [`logs`](#logs). The log is one file per command, `<run id>.jsonl`, with one JSON line per event, written as the command goes, so a command that is killed keeps the lines it had written.

- **Where.** `~/.smokejumper/logs/<run id>.jsonl`, under the home folder read from `HOME` (`USERPROFILE` on Windows). `SMOKEJUMPER_LOG_DIR`, an absolute path, moves the folder. The folder is shared by every project of the user. A command that makes a run folder (`run`, `crawl`, `baseline`, `plan --pack`, `plan --refresh`) names its log after that run's id, so the log of a run is found by the id in `latest.txt`; the other commands name theirs after the time they started. The name of a log file carries the computer's short name as a run id does (`<time>-<computer>-<4 hex>.jsonl`), unless [`runIdHost`](config.md#runidhost) is `false`; a command that exits 2 before it has read the config logs under a name with no computer name. With no home folder and no `SMOKEJUMPER_LOG_DIR` there is no log and nothing is printed.
- **What a line holds.** `start` (the command, the names of the options given and never their values, the tool, Node and OS versions, the working folder), `run` (the run id and folder, the mode, the base URL, the git commit), `round`, `pass-start` and `pass-end` (route, URL, screen size, outcome, finding count, duration), `finding` (id, source, severity, gating, status, route, URL, screen sizes), `warning` and `error` (the `warning: ` and `error: ` lines the command printed), `result` (verdict, exit code, counts, the path of the report, the app version) and `end` (exit code, duration, pass count). The time is on every line.
- **What it never holds.** No header, no cookie, no state file, no request or response body, no finding message and no page text: no line type has a field for them. Every string is also cut to 500 characters and redacted like a finding, and the values the command knows are secrets (the values of `http.headers`, those of `SMOKEJUMPER_HEADERS`, the `http.credentials` password and the model API key) are removed by value from every line, also from an error line that quotes one. A value shorter than 8 characters is not removed by value: a short text would be taken out of every line that holds it. Such a value that an error line quotes stays in the log as it is (a URL's user info and a sensitive query value are still masked by their shape). Use a header value or a password of 8 characters or more. The line also loses the DEL, C1 and bidi control characters that a terminal acts on (each run of DEL and C1 controls becomes one space, a bidi control is dropped), so a page's text in a warning cannot move the cursor or reorder a line of the file when it is shown.
- **How big it gets.** At most 20,000 lines and 15 MiB of lines per file, whichever comes first, so [`logs show`](#logs), which refuses a file over 16 MiB, reads every log the tool writes (a line can be about 3 KB, so a run whose pages have very long routes reaches the 15 MiB first). After that the events are left out and counted: the first one writes a `{"event":"truncated"}` line with no count, and the command's last lines are the first `result`, one `{"event":"truncated","dropped":<n>}` line with the total, and `end`. Add up the `dropped` of every `truncated` line and you have the number of events the file does not hold. The first `result` and the `end` line are kept past the bounds.
- **Who can read it.** The file has mode `0600`. A folder that the command makes (the parents too) has mode `0700`; a folder that already exists keeps the mode it has, so one that others can read stays readable. On Linux and macOS the folder, new or old, is refused when it is a link, is not yours or can be written by group or others.
- **When it fails.** One line, `warning: run log is off: <why>` (the error code, not its text), is printed once and the log is off for the rest of the command. It is never an exit code, and `--quiet` does not print it.
- **How many stay.** [`logs.keep`](config.md#logs) files (default 200, the newest by name). When a command ends it removes the oldest log files beyond that, but only a file that is a run log of this tool (it starts with the tool's own marker) and was last written more than an hour ago, so the folder can hold more for an hour after a burst of runs. `logs.keep: 0` stops the command that reads it from writing a log and removes nothing. The key is read once the config is loaded: a command that exits 2 before that (a bad `--run-id`, a crawl URL, `--viewports` or `--max-pages` that is refused, a config that cannot be loaded) still writes a log of its error.

## Exit codes

| Code | Meaning | Typical causes |
| --- | --- | --- |
| 0 | Pass | No gating findings. `impact`, `init`, `auth`, `report`, `runs`, `review`, `spec`, `comment`, `baseline` and `skills` exit 0 when they did their job (`skills status` exits 0 for every state, and a skipped skill folder is not an error). |
| 1 | Gating findings | A new finding from a gating check, a failed flow, or a [page finding](checks.md#page-findings) (a page that did not load, or was sent to a login page or another origin), on a spec that is not a draft or on a crawled page that no draft spec covers. For `auth from-chrome` and `auth login`: nothing was saved (the sign-in is missing, was not allowed or did not carry over). |
| 2 | Config or infrastructure error | An unknown command or flag, a missing argument, a missing or invalid config, an invalid spec, an unreachable app, a start URL that is not an HTML page, a crawl start URL on an excluded path, that redirects to another site or that changes origin more than 3 times, a Node older than 22.18, or 23.0 to 23.5, which do not strip types by default (the CLI says so and does nothing else), a browser that is not installed (`npx playwright install chromium`), a GitHub API error. A browser that disconnects mid-run also exits 2, but the run directory then holds a partial `report.json` (`summary.exitCode` 2, a last warning `run stopped early: ...`) with the pages and findings measured before the stop. |
| 3 | The run did not complete and nothing gates | The time budget (`budget.maxMinutes`) ran out and page passes were skipped; the model budget (`budget.maxUsdPerRun`) ran out and flow steps or judgments were skipped; a check threw on a page or its page stopped answering (`pages[].incomplete`); or a flow of an approved spec had no model or cached action to run. `baseline` exits 3 when the run did not complete (a page that did not load or landed elsewhere counts), whatever else it found, and then writes no file. For `auth from-chrome` and `auth login`: the state was saved, but the check could not confirm the sign-in (D293). |

1 wins over 3: a run with gating findings and skipped passes exits 1.

## Environment variables

| Variable | Read by | Effect |
| --- | --- | --- |
| `CI` | `report`, `auth login`, and the eight commands that write a [run log](#the-run-log) | Set to anything but empty, `0` or `false`: `report` prints the report path instead of opening it, `auth login` exits 2 (there is no one to sign in), and the eight commands print the plain lines on stderr, even on a terminal and with `FORCE_COLOR` set (D340). |
| `SMOKEJUMPER_PLAIN` | `run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome`, `auth login` | Set to anything but empty, `0` or `false`: print the plain lines on stderr, as with `CI`, and nothing else changes (`report` still opens a browser, `auth login` still opens a window). For an agent whose shell is a pseudo-terminal and that sets no `CI`. |
| `NO_COLOR` | the same eight commands | Not empty: no colour in the rich layout. `FORCE_COLOR` wins over it. No effect in the plain layout, which has no colour. |
| `FORCE_COLOR` | the same eight commands | Not empty: colour in the rich layout, whatever `NO_COLOR` says; `0` or `false` turns it off. It never makes the plain layout coloured, and never colours a pipe. |
| `TERM` | the same eight commands | `dumb` gives the plain lines. |
| `HOME` (`USERPROFILE` on Windows) | `skills install --global`, `skills status`, `auth from-chrome` (without `--endpoint`), the [run log](#the-run-log) | The home directory: `install --global` writes under it (unset or empty exits 2), `status` lists a skill folder found there, `auth from-chrome` looks for Chrome's user-data folder under it (on Windows it reads `LOCALAPPDATA` instead), and the eight commands that write a run log put it in `<home>/.smokejumper/logs`. Read from the environment, never from the operating system. A home that is unset, empty or not an absolute path means no run log, and no line about it. |
| `SMOKEJUMPER_LOG_DIR` | `run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome`, `auth login` | The folder of the [run log](#the-run-log), instead of `<home>/.smokejumper/logs`. It must be an absolute path: anything else turns the log off with `warning: run log is off: SMOKEJUMPER_LOG_DIR must be an absolute path`. Unset or empty means the home folder. The tests and the eval set it to a folder of their own, so they never write to the real home. |
| `DISPLAY`, `WAYLAND_DISPLAY` | `auth login` | On Linux one of them must be set, or there is no screen for the window and the command exits 2. Not read on macOS and Windows. |
| `GITHUB_TOKEN` | `comment` | The token for the GitHub API; needs `pull-requests: write`. |
| `GITHUB_REPOSITORY` | `comment` | `owner/name` when `--repo` is not given; part of the workflow run link. |
| `GITHUB_EVENT_PATH` | `comment` | The event file the pull request number is read from when `--pr` is not given. |
| `GITHUB_API_URL` | `comment` | The API base URL (default `https://api.github.com`; GitHub Enterprise Server uses `https://<host>/api/v3`; plain `http:` is refused except on a loopback host). |
| `GITHUB_SERVER_URL`, `GITHUB_RUN_ID` | `comment` | With `GITHUB_REPOSITORY`, the link to the workflow run in the comment. |
| `PREVIEW_URL` | the `init` config template | The app's URL; the template falls back to the framework's dev-server URL: `http://localhost:3000`, or port 4321 for `astro` and 5173 for `vite`. |
| `SMOKEJUMPER_USER_EMAIL`, `SMOKEJUMPER_USER_PASSWORD` | the `init` auth setup template | Credentials the sign-in stub fills in. |
| `SMOKEJUMPER_HEADERS` | `run`, `crawl`, `baseline`, `plan`, `auth from-chrome` (its preflight and its check), `auth login` | HTTP headers for a protected preview, one `Name: value` per line, merged over the config's [`http.headers`](config.md#http) and sent to the app's own origin only; the exception is a crawl of another origin than the config's `baseURL`, which sends them to the origin it crawls (see [`crawl`](#crawl)). The planned Action's `headers` input would set it (the Action is unreleased, D196). A bad line exits 2, naming its number. |
| `SMOKEJUMPER_APP_VERSION` | `run`, `crawl`, `baseline` | The version of the app under test, recorded as `run.app` with `source: env`; it wins over [`app.version`](config.md#app) of the config, over the `version` of `package.json` and over what the first page says, and it applies to a crawl of any URL because you gave it for that run. Unset or empty means no version from here. A value that is not 1 to 64 characters from letters, digits, `.`, `_`, `+` and `-` starting with a letter or a digit, or that has the shape of a secret, exits 2 before any browser starts; the message names the rule and never the value (D347). |
| `SMOKEJUMPER_RUN_ID` | `run`, `crawl`, `baseline`, `plan --pack`, `plan --refresh` | The same as `--run-id <name>`, which wins when both are given: file the run under `<runsDir>/<name>/`. Unset or empty means no name. A value that is not a valid name exits 2 with the rule, unless `--run-id` is given: then the variable is not read. Other commands, and `plan` without `--pack` or `--refresh`, ignore it. |
| `SMOKEJUMPER_RUN_ID_HOST` | `run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome`, `auth login` | `0` leaves the short name of this computer out of the run id, and so out of `run.id`, the title of `report.html`, the name of the shareable copy and the name of the run-log file, for any run, with a config or without one; it wins over [`runIdHost: true`](config.md#runidhost). Unset or empty: the config decides (`runIdHost`, default on), as for `SMOKEJUMPER_RUN_ID`, so a CI file that leaves the value blank does not fail. Any other value, `1` and `false` included, exits 2 with `SMOKEJUMPER_RUN_ID_HOST "<value>": the accepted values are 0 (...) or unset (...)`, before a run folder is made (D374). |
| `SMOKEJUMPER_BROWSER_WS` | `run`, `crawl`, `baseline` | A test seam (D84), not a stable interface: connect to this Playwright browser server instead of launching Chromium. A connection that fails is reported with its error code or HTTP status only, never with the address, which may hold an account or a token. Both `auth` commands refuse it (exit 2): `from-chrome` checks your sign-in only in a browser it starts itself, and `login` opens a window on this computer. |
| `SMOKEJUMPER_BROWSER_CDP_PORT` | `run`, `crawl`, with `--lighthouse` when `SMOKEJUMPER_BROWSER_WS` is set | The loopback DevTools port of the browser that `SMOKEJUMPER_BROWSER_WS` connects to, for Lighthouse to attach to. Unset or empty: Lighthouse is skipped with a warning. It must be the port of that same browser: Smokejumper does not check, and Lighthouse would measure a page in another one. Smokejumper sets no cookie in that browser's default context. Anything but a port from 1 to 65535 exits 2. Not read when the CLI launches its own browser, which picks its own port. |

The default `model.apiKeyEnv`, `SMOKEJUMPER_API_KEY`, holds the model API key (never a config value). `impact` runs git with `GIT_TERMINAL_PROMPT=0`, so git never prompts for credentials.
