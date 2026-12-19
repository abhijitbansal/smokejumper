# The `security` check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. Every test follows `.agents/skills/test-quality/SKILL.md`.

**Goal:** A ninth code check, `security`, that reads the responses and the loaded page of every page pass and reports seven passive rules as advisory findings, without ever printing a secret.

**Architecture:** Rule ids and the suppression grammar live in `@smokejumper/spec`. Secret shapes live in `@smokejumper/core` beside `redactText`, which now masks them in every string that leaves a run (report, request log, stderr). `@smokejumper/checks` gets two pure audit modules (plain facts in, issues out) and one session that gathers the facts with Playwright listeners and one in-page read. The CLI passes the config's rule switches through the run plan. `eval` scores the check in its own section, on `fixtures/buggy-shop` only.

**Tech Stack:** TypeScript, Playwright 1.64.1 (`response.headersArray()`, `request.headerValue()`), zod, picomatch, vitest (projects `unit` and `browser`), `@fast-check/vitest`, StrykerJS. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-15-chrome-signin-and-security-check-design.md`, Part 2 only. Part 1 (`smokejumper auth`) is another plan and another agent, working in the same tree: expect `packages/core/src/auth.ts` and `packages/cli/src` to move under you, and rebase rather than overwrite.

**Base:** `7d0067c` on the v0.2.0 branch.

## Global Constraints

- AGENTS.md in full. Commands run as `npx -y pnpm@12.23.0 <cmd>`. One test file: `npx -y pnpm@12.23.0 vitest run --project unit <file>` or `--project browser <file>`.
- Package graph (D14): `spec` <- `core` <- `checks`. `checks` never imports `ai`. `core` imports only `spec`. Scripts under `scripts/` import nothing from `packages/`.
- TDD: write the test, run it, see it fail for the stated reason, then write the code. A test that passes before the code needs a mutation proof (break the code, see the test fail, restore).
- Every must-not page has a positive control in the same file, and asserts `warnings` is `[]` and `page.incomplete` is `undefined`.
- Browser tests: one browser at a time (`pgrep -fl chrome-headless-shell` first), own loopback servers on port 0, `blockNonLoopback` in every context, no `waitForTimeout`, no wall-clock margin under 1 s.
- **No secret-shaped literal in any committed file** (source, test, fixture, doc, this plan). Build every trigger string from parts at run time, as the tables below do. A push-protection scanner must find nothing.
- Every finding of this check has `gating: false`. No rule gates in 0.2.0 (P19).
- Header values and cookie values are never copied into a finding, a warning or a log line. Names only.
- Decisions: D280 to D289 only. Each entry is written in the commit of the task that names it.
- Commits: conventional message, one logical change, named files staged, **no attribution trailer of any kind**. Never push to `main`.
- Size: files under 800 lines, functions under 50.
- Security review trigger: Task 3 (redaction) and Task 10 (the never-print test) get the reviewer with the security lens before the next task starts.

## Read, not run

The planner ran no test, no eval and no browser. These are facts read from the code at the base commit.

| Fact | Where |
| --- | --- |
| `CheckId` is a closed union of eight; `FindingSource = CheckId \| 'flow' \| 'page'` | `packages/core/src/types.ts:8-17` |
| The report's `source` is a closed `z.enum` | `packages/core/src/report-schema.ts:7-18` |
| `groupKey = sha256(source NUL normalizeTarget(target) NUL rule)`, `rule = details.ruleId`; the route is not in it | `packages/core/src/findings.ts`, `packages/core/src/report-builder.ts` (`ruleOf`) |
| `redactText` is the one choke point: report (`redactDeep`), request log, every stderr line | `packages/core/src/redact.ts:83`, `packages/core/src/request-log.ts:207`, `packages/cli/src/commands/shared.ts:126-129` |
| The credential-name list is an unexported regex, and it holds `code` and `key` as substrings | `packages/core/src/redact.ts:9` |
| The request log keeps three response headers and never `set-cookie` (D178) | `packages/core/src/request-log.ts` (`KEPT_RESPONSE_HEADERS`) |
| `response.headers()` leaves out cookie headers; `headersArray()` gives all, names not lower-cased, a repeated `Set-Cookie` usually as separate entries | `playwright-core@1.64.1` `types/types.d.ts:22919-22933` |
| The config has no `checks` key; `NESTED_KEYS` validates one level only | `packages/spec/src/config.ts:127-159` |
| A spec's suppression kind per check is one of the `CHECK_KEYS`; `perf` uses `ignore` | `packages/spec/src/schema.ts:51-59` |
| Flow passes run only `listener: true` checks | `packages/core/src/run.ts` (`deps.checks.filter((c) => c.listener)`) |
| A check that throws marks the page `incomplete` (exit 3, D140) | `packages/core/src/page-pass.ts` |
| `scoreRun` drops only `perf`; every other live finding with no planted item is a false positive | `scripts/eval-score.ts:156-167` |
| `fixtures/buggy-shop` sends no security header and runs on `http` | `fixtures/buggy-shop/next.config.ts:3`, `fixtures/buggy-shop/smokejumper.config.ts` |
| The test servers are `node:http` only. An `https` origin is faked by route fulfilment in one core test | `test/helpers/static-server.ts:73`, `packages/core/test/run.browser.test.ts:64-105` |
| `test/eval-score.test.ts` is 709 lines; `packages/spec/test/config.test.ts` is 464 | `wc -l` |
| README is 119 lines of 120 | `wc -l README.md` |

## Design decisions the tasks rest on

### Rule ids and severities

`SECURITY_RULES = ['secret-in-url', 'secret-in-page', 'mixed-content', 'cookie-flags', 'missing-headers', 'open-cors', 'server-disclosure'] as const`, `type SecurityRuleId = (typeof SECURITY_RULES)[number]`, in `packages/spec/src/security.ts`. Severities: `high`, `high`, `high`, `medium`, `low`, `medium`, `info`, in that order.

### Where each rule reads its input

| Rule | Input | Read by |
| --- | --- | --- |
| `secret-in-url` | The URL of every request of the pass, any origin | `page.on('request')`, `request.url()` |
| `secret-in-page` | The DOM after load as HTML (inline scripts included), with every `code[data-smokejumper-ignore]` and `pre[data-smokejumper-ignore]` removed from a clone; and the text of every console message | one `evalInPage` in `collect`; `page.on('console')` |
| `mixed-content` | Only when the page URL is `https:`. The resolved URLs of `script[src]`, `img[src]`, `link[rel~=stylesheet][href]`, `iframe[src]`, `audio[src]`, `video[src]`, `source[src]`, `object[data]`, `embed[src]` and `form[action]`; and the `http:` request URLs the browser reports that are not main-frame navigations. Anchors are never read | the same `evalInPage`; `page.on('request')` |
| `cookie-flags` | The `Set-Cookie` entries of responses from the page's origin | `await response.headersArray()` |
| `missing-headers` | The headers of the document response: the last main-frame navigation response that is not a redirect. Plus whether the DOM has a `<meta http-equiv="Content-Security-Policy">` or a `<meta name="referrer">` | `headersArray()`; the same `evalInPage` |
| `open-cors` | `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials` of responses from the page's origin or an `apiOrigins` origin | `headersArray()` |
| `server-disclosure` | Header names (and for `Server` and `X-AspNet-Version`, whether the value holds a version) of responses from the page's origin | `headersArray()` |

### Live header reading (D287)

`response.headers()` hides `Set-Cookie`, and the request log stores no cookie header by design (D178). So the session listens to `page.on('response')` in `setup`. For a response whose URL origin is `ctx.origin` or one of `ctx.apiOrigins`, it starts one `response.headersArray()` read, reduces the result at once to facts (cookie name and flags, the two CORS values, disclosed header names, and for the document response the lower-cased name list plus the CSP and `X-Content-Type-Options` values), and drops the array. A response from any other origin is never read. Each read is tracked in a pending set; `collect` waits for the set with a bound of `HEADER_SETTLE_MS = 5000` and never rejects (the `track`/`settle` shape of `packages/core/src/request-log.ts`). A read that fails or times out adds one warning (`security: response headers of N response(s) could not be read`) and never throws: an advisory check must not turn a run into exit 3 (D140).

The plugin is `listener: false`: it runs in page passes only. Known limit: the `Set-Cookie` of a sign-in flow is not seen.

### Secret shapes (D283)

In `packages/core/src/secret-shapes.ts`, so `redactText` can use them (`core` cannot import `checks`). Every pattern starts at a literal prefix behind a lookbehind, so a long hostile run is read once.

| Kind (slug) | Label | Pattern | In page | Trigger (built) | Must not match |
| --- | --- | --- | --- | --- | --- |
| `pem-private-key` | `PEM private key` | `/-----BEGIN (?:RSA \|EC \|DSA \|OPENSSH \|ENCRYPTED )?PRIVATE KEY-----(?:[A-Za-z0-9+\/=\\\s:,]\|-(?!----))*(?:-----END (?:RSA \|EC \|DSA \|OPENSSH \|ENCRYPTED )?PRIVATE KEY-----)?/g` (the body is read one character at a time and stops at a run of five dashes, so the whole block is one match and the work is linear) | yes | `['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ') + '\n' + 'MIIB'.repeat(12) + '\n' + ['-----END', 'RSA PRIVATE', 'KEY-----'].join(' ')` | `['-----BEGIN', 'PUBLIC', 'KEY-----'].join(' ')` |
| `aws-access-key-id` | `AWS access key id` | `/(?<![A-Z0-9])(?:AKIA\|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g` | yes | `'AK' + 'IA' + 'A1B2C3D4E5F6G7H8'` | `'AK' + 'IA' + 'A1B2C3D4E5F6G7H'` (15 characters) |
| `github-token` | `GitHub token` | `/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,255}\|github_pat_[A-Za-z0-9_]{82})(?![A-Za-z0-9_])/g` | yes | `'gh' + 'p_' + 'a1B2'.repeat(9)` | `'gh' + 'p_' + 'a1B2'.repeat(8)` (32 characters) |
| `stripe-live-secret-key` | `Stripe live secret key` | `/(?<![A-Za-z0-9_])(?:sk\|rk)_live_[A-Za-z0-9]{24,}/g` | yes | `'sk' + '_live_' + 'a1B2'.repeat(6)` | `'pk' + '_live_' + 'a1B2'.repeat(6)`; `'sk' + '_test_' + 'a1B2'.repeat(6)` |
| `slack-token` | `Slack token` | `/(?<![A-Za-z0-9-])xox[abprs]-[A-Za-z0-9-]{10,}/g` | yes | `'xo' + 'xb-' + '1234567890-abcdefghij'` | `'xo' + 'xb-' + '12345'` |
| `google-api-key` | `Google API key` | `/(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g` | yes | `'AI' + 'za' + 'a1B2_'.repeat(7)` | `'AI' + 'za' + 'a1B2_'.repeat(6)` (30 characters) |
| `jwt` | `JWT` | `/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g` | no (URLs only) | `['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.')` | `['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.')` (the payload is not JSON) |

(The `\|` in the table is a plain `|` in the code.)

A match is shown as its first 4 characters, then `…REDACTED`. A finding message says `<label> <first 4>…REDACTED`, for example `AWS access key id AKIA…REDACTED`. `redactText` replaces every match of all seven patterns with `<first 4>…REDACTED` after its existing work, so a secret that another check quotes (a console error, a failed request URL, the request log) is masked too. The masked form matches no pattern, so the function stays idempotent.

### Targets, grouping and fingerprints (D284)

A target holds no route, no value and no secret, so `groupKey` (which has no route in it) gives one row per fix across routes with no change to the grouping code, and the fingerprint (`source`, route, target) is the same on every run. Every finding sets `details.ruleId` and `details.subject`.

| Rule | Target | Subject (what a suppression glob is matched against) |
| --- | --- | --- |
| `secret-in-url` | `<host> <parameter name>`; `<host> jwt` when the JWT is in the path | `<host>` |
| `secret-in-page` | the kind slug, for example `aws-access-key-id` | the same |
| `mixed-content` | `<host><path>` of the resource; `form <host><path>` for a form | `<host><path>` |
| `cookie-flags` | the cookie name | the same |
| `missing-headers` | one of `content-security-policy`, `frame-protection`, `x-content-type-options`, `strict-transport-security`, `referrer-policy` | the same |
| `open-cors` | the path for the page's origin; `<host><path>` for an `apiOrigins` origin (D211 convention, `hostAndPath`) | the same |
| `server-disclosure` | the header name, lower case | the same |

One finding per rule and target per page. `cookie-flags` gives one finding per cookie, and its message lists every missing flag. Known limit, recorded in D284: a cookie that loses a second flag keeps its fingerprint, so a baseline entry covers it.

### How each rule decides (D285 and D286)

- **`missing-headers`.** `content-security-policy`: no `Content-Security-Policy` header and no meta CSP (`Content-Security-Policy-Report-Only` does not count). `frame-protection`: no `frame-ancestors` directive in the CSP header and no `X-Frame-Options` header (a meta CSP does not count). `x-content-type-options`: the header is absent or its trimmed value is not `nosniff`, any case. `strict-transport-security`: page is `https:` and the header is absent. `referrer-policy`: no header and no `<meta name="referrer">`. With `devServer`, `content-security-policy` and `strict-transport-security` are skipped.
- **`cookie-flags`.** Only cookies set by the page's origin. A cookie that deletes (`Max-Age=0`, a negative `Max-Age`, or an empty value) is skipped. `Secure` is required for every cookie when the page is `https:`. `HttpOnly` and `SameSite` are required only for a session-like name: `/session|auth|token|jwt|(?:^|[^a-z0-9])sid(?:$|[^a-z0-9])|sid$/i` (so `sidebar_state` is not one, and `connect.sid` and `PHPSESSID` are), and never for a name that holds `csrf` or `xsrf` (`csrftoken`, `XSRF-TOKEN`: script reads those by design). The spec's "any such cookie" is read as "any session-like cookie".
- **`open-cors`.** Fires on `Access-Control-Allow-Origin: *` together with `Access-Control-Allow-Credentials: true`. **The spec's second clause ("or echoes an `Origin` it was not sent") is not built.** A passive reader cannot tell a reflected origin from an allow-listed one, and the literal reading (the header names an origin the request did not send) fires on a correct static allow-list. Probing with a forged `Origin` is a non-goal of the spec. D285 records this; the lead may overrule it before Task 5.
- **`server-disclosure`.** `X-Powered-By` present with any value; `Server` or `X-AspNet-Version` whose value matches `/\d+(?:\.\d+)+/`.
- **`secret-in-url`.** (a) A JWT-shaped value anywhere in the URL, any origin, except under a parameter named exactly `code` or `state` on a request to the page's origin. (b) A query parameter whose name `isSensitiveQueryName` accepts, whose name is not exactly `code` or `state`, whose decoded value matches `/^[A-Za-z0-9._~+\/=-]{16,}$/` (one token of 16 or more characters: a search phrase is not a credential), on a request to an origin that is neither the page's nor in `apiOrigins`.
- **`secret-in-page`.** The six page shapes, scanned in Node over the HTML (first 2,000,000 characters; a longer page adds the warning `security: the page HTML is over 2 MB; only the first 2 MB were scanned`) and over at most 500 console messages. One finding per kind per page. **A secret whose exact text also stands inside a marked block is exempt wherever else it appears on the page.** This is needed, not a nicety: a framework repeats rendered text in an inline script (measured on the built fixture: `fixtures/buggy-shop/.next/server/app/about.html` holds the visible text `Perf lab` twice, once in the markup and once in a `self.__next_f.push(...)` script), so removing the marked block from the DOM is not enough. Known limit: a multi-line shape (a PEM block) is escaped in such a script and no longer has the same text, so it still fires; `secret-in-page pem-private-key` in the spec suppresses it.
- **`mixed-content`.** Nothing when the page URL is not `https:`. A resource or form action whose URL starts with `http:` and whose host is not `localhost`, `127.0.0.1` or `[::1]` (browsers do not treat loopback as mixed content).

### Config and spec shape (D281 and D282)

Config, a new top-level key:

```ts
checks?: { security?: { enabled?: boolean; rules?: Partial<Record<SecurityRuleId, boolean>> } }
```

Resolved: `checks.security = { enabled: true, rules: <all seven true> }` unless set. Errors (exit 2):

- `unknown config key "checks.perf"; accepted keys: security`
- `unknown config key "checks.security.rule"; accepted keys: enabled, rules`
- `unknown config key "checks.security.rules.missing-header"; accepted keys: secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure`
- `invalid config key "checks.security.enabled": …` and `invalid config key "checks.security.rules.missing-headers": …` for a non-boolean (worded like the `perf.gateBudgets` case, `packages/spec/test/config.test.ts:59`).

Spec: `checks.security.ignore`, entries `<rule>` or `<rule> <glob>`, the grammar of `checks.perf.ignore`. The glob is matched against the finding's subject with `matchesPathGlobs([glob], subject, { nocase: true })`. Errors: `"<entry>": unknown security rule "<rule>"; accepted: <the seven>` and, for a rule of `*` or a blanket glob, `"<entry>": ` followed by `BLANKET_REASON`. The spec text says "the spec's existing `checks` and `allow` keys"; the kind for this check is `ignore`, because `allow` belongs to other checks (`packages/spec/src/schema.ts:51`).

### Eval and fixtures (D288)

`scoreRun` drops `security` findings and `check: security` items, exactly as it drops `perf`. `scoreSecurity` and `gateSecurity` score them apart, on `fixtures/buggy-shop` only: recall 100 percent, 0 false positives, a finding need not gate. `lintHeldOutSecurity` refuses a `check: security` item in the held-out manifest.

Because any unplanted `security` finding is a false positive in its own section, the fixture must be clean everywhere else. `fixtures/buggy-shop/next.config.ts` gets a `headers()` that sends `Content-Security-Policy: frame-ancestors 'self'` (it restricts nothing a page loads), `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` on every page route except the planted one. Planted pages:

| Route | Plants | How |
| --- | --- | --- |
| `/security` | nothing (index, linked from `/about` with `prefetch={false}` links) | page |
| `/security/missing-headers` | `missing-headers` | left out of the global `headers()` |
| `/security/server-disclosure` | `server-disclosure` | `headers()` adds `X-Powered-By: buggy-shop` for this route |
| `/security/cookie-flags` | `cookie-flags` | `headers()` adds `Set-Cookie: sid=fixture; Path=/security/cookie-flags` |
| `/security/open-cors` | `open-cors` | `headers()` adds `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Credentials: true` |
| `/security/secret-in-page` | `secret-in-page` | a server component renders an AWS-shaped string built at render time |
| `/security/secret-in-url` | `secret-in-url` | an image from the same server under its other loopback name (`127.0.0.1` when the page is on `localhost`), with `?api_key=` and a 20-character built value |
| `/security/ok` | six traps, one per rule above | see Task 11 |

`mixed-content`, the `Secure` half of `cookie-flags` and `strict-transport-security` fire on `https` only, and the fixture is `http`. They are not planted; unit rows and one browser test cover them. This is said in `docs/checks.md` and in the final report.

### Tests that exist today (D289)

When `security` joins `defaultChecks`, every test page served by a bare loopback server gets `missing-headers` findings. `test/helpers/static-server.ts` therefore sends the three document headers on every navigation (a request with `sec-fetch-dest: document`) unless the server is started with `documentHeaders: false`. This is the `cache-control` move of the perf phase: the test pages become what a real site sends. The remaining failures are sorted one by one in Task 10.

## Review Focus

1. **No secret is printed.** A matched secret appears nowhere but as kind and first 4 characters. Pinned by the property test of Task 3 and the marker test of Task 10 (`report.json`, `report.html`, `summary.md`, `junit.xml`, the request logs, stdout and stderr).
2. **No value of a header or cookie leaves the session.** Pinned by the value-marker assertions of Task 7.
3. **Advisory always.** Every `security` finding has `gating: false` and a run with only such findings exits 0. Pinned by Task 7, Task 8 and Task 10.
4. **One row per fix, stable fingerprints.** The same missing header on two routes is one group with two fingerprints, equal across two runs. Pinned by Task 4 (report builder) and Task 10 (two CLI runs).
5. **No other eval number moves.** The gate score never sees a `security` finding or item, and the security section is scored apart. Pinned by Task 9, and by the before and after tables of Task 11.

## File Structure

| File | New | Holds | Lines (estimate) |
| --- | --- | --- | --- |
| `packages/spec/src/security.ts` | yes | `SECURITY_RULES`, `SecurityRuleId`, `SecurityRuleSwitches`, `DEFAULT_SECURITY_RULES` | 30 |
| `packages/spec/src/patterns.ts` | | `parseSecurityPattern`, `securityPatternProblem` beside the perf pair | 133 to 160 |
| `packages/spec/src/schema.ts`, `parse.ts` | | `ChecksConfig.security`, `CHECK_KEYS.security`, the `suppressionProblem` case | small |
| `packages/spec/src/config.ts` | | the `checks` key, its validation and defaults | 460 to 520 |
| `packages/core/src/secret-shapes.ts` | yes | `SECRET_SHAPES`, `findSecrets`, `maskSecrets` | 110 |
| `packages/core/src/redact.ts` | | calls `maskSecrets`; exports `isSensitiveQueryName` | 101 to 115 |
| `packages/core/src/security.ts` | yes | `SecurityContext`, `SecurityFindingDetails` | 30 |
| `packages/core/src/types.ts`, `report-schema.ts`, `page-pass.ts`, `run.ts`, `index.ts` | | `'security'` in the unions; the context through plan, pass and check | small |
| `packages/checks/src/security-audits.ts` | yes | header-backed rules, pure | 220 |
| `packages/checks/src/security-content.ts` | yes | URL, page-text and mixed-content rules, pure | 200 |
| `packages/checks/src/security-dom.ts` | yes | the in-page read | 70 |
| `packages/checks/src/security.ts` | yes | the session and the plugin | 230 |
| `packages/checks/test/fixtures/pages/security/*.html` | yes | a `trigger-<rule>.html` and a `clean-<rule>.html` per rule | 14 small files |
| `test/helpers/https-front.ts` | yes | an `https://localhost:<port>` origin served from a plain loopback server | 40 |
| `scripts/eval-score.ts`, `scripts/eval.ts` | | the security section | 375 to 440, 439 to 465 |
| `test/eval-security.test.ts` | yes | its tests (`test/eval-score.test.ts` is near the limit) | 200 |
| `packages/cli/test/security.browser.test.ts` | yes | config switches, the marker test, two-run fingerprints | 300 |
| `packages/report/test/security.test.ts` | yes | Findings tab, Overview count, no new tab | 90 |
| `fixtures/buggy-shop/app/security/**`, `next.config.ts`, `manifest.json`, `smokejumper/specs/security-*.md` | yes | planted pages, traps, headers | 8 pages, 8 specs |

---

## Task 1: Rule ids and the spec suppression grammar

**Files:**
- Create: `packages/spec/src/security.ts`, `packages/spec/test/security.test.ts`
- Modify: `packages/spec/src/patterns.ts`, `packages/spec/src/schema.ts`, `packages/spec/src/parse.ts`, `packages/spec/src/index.ts`, `packages/spec/test/properties.test.ts` (`checksArb`, lines 31-39), `packages/spec/test/spec.test.ts` (the accepted-checks message), `docs/specs.md`, `docs/DECISIONS.md` (D281)

**Interfaces:**
- Consumes: `BLANKET_REASON`, `isBlanketGlob`, `parsePerfPattern` (`packages/spec/src/patterns.ts`).
- Produces:

```ts
// packages/spec/src/security.ts
export const SECURITY_RULES = ['secret-in-url', 'secret-in-page', 'mixed-content', 'cookie-flags', 'missing-headers', 'open-cors', 'server-disclosure'] as const;
export type SecurityRuleId = (typeof SECURITY_RULES)[number];
export type SecurityRuleSwitches = Readonly<Record<SecurityRuleId, boolean>>;
export const DEFAULT_SECURITY_RULES: SecurityRuleSwitches; // every rule true

// packages/spec/src/patterns.ts
export function parseSecurityPattern(pattern: string): { rule: string; glob?: string };
export function securityPatternProblem(pattern: string): string | null;

// packages/spec/src/schema.ts
// ChecksConfig.security?: the same shape as ChecksConfig.perf; CHECK_KEYS.security = 'ignore'
```

**Rules:** `patterns.ts` must not import from `security.ts` and back in a cycle: `security.ts` imports nothing, `patterns.ts` imports `SECURITY_RULES` from it. The split of `<rule> <glob>` is the one `parsePerfPattern` does; extract it to one private `splitRulePattern` that both use.

- [ ] **Step 1: Write the failing tests** in `packages/spec/test/security.test.ts`:

```ts
const ACCEPTED = 'secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure';

it('lists the seven rules in report order and switches all of them on by default', () => {
  expect(SECURITY_RULES.join(', ')).toBe(ACCEPTED);
  expect(DEFAULT_SECURITY_RULES).toEqual(Object.fromEntries(SECURITY_RULES.map((r) => [r, true])));
});

it.each([
  ['missing-headers', { rule: 'missing-headers' }],
  ['cookie-flags  theme', { rule: 'cookie-flags', glob: 'theme' }],
  ['  mixed-content cdn.example.test/** ', { rule: 'mixed-content', glob: 'cdn.example.test/**' }],
])('parses %j', (entry, parsed) => {
  expect(parseSecurityPattern(entry)).toEqual(parsed);
});

it.each([
  ['missing-headers', null],
  ['open-cors /api/**', null],
  ['missing-header', `"missing-header": unknown security rule "missing-header"; accepted: ${ACCEPTED}`],
  ['* referrer-policy', `"* referrer-policy": ${BLANKET_REASON}`],
  ['cookie-flags *', `"cookie-flags *": ${BLANKET_REASON}`],
  ['cookie-flags **', `"cookie-flags **": ${BLANKET_REASON}`],
])('securityPatternProblem(%j)', (entry, problem) => {
  expect(securityPatternProblem(entry)).toBe(problem);
});
```

And in `packages/spec/test/spec.test.ts`, beside the perf case at line 88: a spec with `checks: { security: { ignore: ['missing-header'] } }` is rejected at the line of the entry with a message that contains `unknown security rule "missing-header"`; a spec with `checks: { security: { allow: ['x'] } }` is rejected with `unknown key "allow" in checks.security; accepted keys: ignore`; a spec with `ignore: ['missing-headers referrer-policy']` loads and serializes back to the same text. Add `security` to `checksArb` in `properties.test.ts` so the round-trip property covers it.

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/spec/test/security.test.ts`. Expected: the import of `../src/security` fails.
- [ ] **Step 3: Write the code.** `security.ts` as above; the two functions in `patterns.ts`; `security` in `ChecksConfig`, `CHECK_KEYS`, `ChecksSchema` and the `suppressionProblem` switch of `parse.ts:150-175` (it is exhaustive over `keyof ChecksConfig`, so `typecheck` names the place); the exports in `index.ts`.
- [ ] **Step 4: Run and see them pass.** The same command, then `npx -y pnpm@12.23.0 vitest run --project unit packages/spec/test` and `npx -y pnpm@12.23.0 typecheck`. `typecheck` will fail in `packages/core` where a `Record<keyof ChecksConfig, …>` or `CHECK_ID_LIST` consumer is exhaustive over `CheckId`: if so, do Task 4's `CheckId` step now and commit both together.
- [ ] **Step 5: Docs.** `docs/specs.md`: a row for `security` in the Suppressions table (line 166) and the blanket table (line 187), and a `### security.ignore: rule ids` section after `### perf.ignore: audit ids` (line 272) with the grammar, the seven ids, the subject of each rule (the table of this plan) and two examples. `docs/DECISIONS.md`: a new heading `## 2026-12-15: v0.2, the security check` (D280 to D289 all go under it, in number order, whatever the order of the tasks) and **D281**, the grammar, the subject per rule, why `ignore` and not `allow`, why a bare rule is accepted (it is scoped to one route's spec, as in `perf`) and `*` is not.
- [ ] **Step 6: Commit.**

```bash
git add packages/spec/src/security.ts packages/spec/src/patterns.ts packages/spec/src/schema.ts packages/spec/src/parse.ts packages/spec/src/index.ts packages/spec/test/security.test.ts packages/spec/test/spec.test.ts packages/spec/test/properties.test.ts docs/specs.md docs/DECISIONS.md
git commit -m "feat(spec): security rule ids and the checks.security.ignore grammar"
```

---

## Task 2: Config `checks.security`

**Files:**
- Create: `packages/spec/test/config-checks.test.ts`
- Modify: `packages/spec/src/config.ts`, `packages/spec/test/config.test.ts` (the two tests that list the accepted top-level keys, lines 129 and 292), `packages/cli/test/protected-preview.browser.test.ts` only if it lists the top-level keys, `docs/config.md`, `docs/DECISIONS.md` (D282)

**Interfaces:**
- Consumes: `SECURITY_RULES`, `SecurityRuleId`, `SecurityRuleSwitches`, `DEFAULT_SECURITY_RULES` (Task 1).
- Produces:

```ts
export interface SecurityCheckConfig { enabled?: boolean; rules?: Partial<Record<SecurityRuleId, boolean>> }
// SmokejumperConfig.checks?: { security?: SecurityCheckConfig }
// ResolvedConfig.checks: { security: { enabled: boolean; rules: SecurityRuleSwitches } }
```

**Rules:** `NESTED_KEYS` checks one level. The second and third levels (`checks.security.*`, `checks.security.rules.*`) need a hand-written loop like `model.pricing.*` (`config.ts:391-401`), run before zod so the unknown-key message wins over a type message.

- [ ] **Step 1: Write the failing tests** (`resolve` is the helper of `config.test.ts`; copy it):

```ts
const ACCEPTED = 'secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure';

it('the security check is on with every rule on by default', () => {
  expect(resolve({}).checks).toEqual({ security: { enabled: true, rules: DEFAULT_SECURITY_RULES } });
});

it('switches one rule off and leaves the other six on', () => {
  const { rules } = resolve({ checks: { security: { rules: { 'missing-headers': false } } } }).checks.security;
  expect(rules).toEqual({ ...DEFAULT_SECURITY_RULES, 'missing-headers': false });
});

it('switches the whole check off and keeps the rule switches as given', () => {
  expect(resolve({ checks: { security: { enabled: false } } }).checks.security).toEqual({ enabled: false, rules: DEFAULT_SECURITY_RULES });
});

it.each([
  [{ checks: { perf: {} } }, 'unknown config key "checks.perf"; accepted keys: security'],
  [{ checks: { security: { rule: {} } } }, 'unknown config key "checks.security.rule"; accepted keys: enabled, rules'],
  [{ checks: { security: { rules: { 'missing-header': false } } } }, `unknown config key "checks.security.rules.missing-header"; accepted keys: ${ACCEPTED}`],
])('rejects %j', (config, message) => {
  expect(() => resolve(config)).toThrow(message);
});

it('rejects a switch that is not a boolean, naming the key', () => {
  expect(() => resolve({ checks: { security: { enabled: 'no' } } })).toThrow(/invalid config key "checks\.security\.enabled"/);
  expect(() => resolve({ checks: { security: { rules: { 'open-cors': 0 } } } })).toThrow(/invalid config key "checks\.security\.rules\.open-cors"/);
});
```

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/spec/test/config-checks.test.ts`. Expected: `unknown config key "checks"`.
- [ ] **Step 3: Write the code.** `checks` in `TOP_KEYS`, the two interfaces, the schema entry, the hand-written key loops, the defaults in `resolveConfig`. Update the two existing tests that spell out the accepted top-level keys.
- [ ] **Step 4: Run and see them pass.** The same command, then `npx -y pnpm@12.23.0 vitest run --project unit packages/spec/test` and `npx -y pnpm@12.23.0 typecheck`.
- [ ] **Step 5: Docs.** `docs/config.md`: `checks` in the list of top-level keys of the Errors section (lines 33-36), a row in the Keys table, a `### checks` section (the shape, the defaults, the three error forms, and that a spec's `checks.security.ignore` is the narrower tool), and the key in "A config with every key" (line 245). `docs/DECISIONS.md`: **D282**, the new top-level key and why it is not under an existing one, the error wording, and that `enabled: false` removes the plugin from the run while a rule switch only drops that rule's findings.
- [ ] **Step 6: Commit.**

```bash
git add packages/spec/src/config.ts packages/spec/test/config-checks.test.ts packages/spec/test/config.test.ts docs/config.md docs/DECISIONS.md
git commit -m "feat(spec): config checks.security switches the check or single rules off"
```

---

## Task 3: Secret shapes and masking in `redactText`

**Security review after this task.** Dispatch the reviewer with the security lens named before Task 4.

**Files:**
- Create: `packages/core/src/secret-shapes.ts`, `packages/core/test/secret-shapes.test.ts`
- Modify: `packages/core/src/redact.ts`, `packages/core/src/index.ts`, `packages/core/test/redact.test.ts`, `stryker.config.json` (`mutate` gains `packages/core/src/secret-shapes.ts`), `docs/DECISIONS.md` (D283)

**Interfaces:**
- Consumes: `REDACTED` (`packages/core/src/redact.ts`). To avoid a cycle, move `REDACTED` into `secret-shapes.ts` and re-export it from `redact.ts`.
- Produces:

```ts
// packages/core/src/secret-shapes.ts
export type SecretKind = 'pem-private-key' | 'aws-access-key-id' | 'github-token' | 'stripe-live-secret-key' | 'slack-token' | 'google-api-key' | 'jwt';
export interface SecretShape { readonly kind: SecretKind; readonly label: string; readonly pattern: RegExp; readonly inPage: boolean }
export const SECRET_SHAPES: readonly SecretShape[]; // the seven rows of the table above, in that order
export const SHOWN_CHARS = 4;
export interface SecretHit { readonly kind: SecretKind; readonly label: string; /** `<label> <first 4>…REDACTED` */ readonly shown: string }
/**
 * Every match in `text`, in order of position. `kinds` narrows the shapes tried. A match whose exact text is also a
 * match in `exempt` is left out (the compare happens in here, so no caller ever holds a matched text).
 */
export function findSecrets(text: string, options?: { kinds?: readonly SecretKind[]; exempt?: string }): SecretHit[];
/** `text` with every match of every shape replaced by `<first 4>…REDACTED`. Linear in the text. Idempotent. */
export function maskSecrets(text: string): string;

// packages/core/src/redact.ts
/** Whether a query parameter name is a credential name (the list `redactText` uses), decoded first. */
export function isSensitiveQueryName(name: string): boolean;
// redactText(text) = maskSecrets(<its present result>)
```

**Rules:** `SecretHit` has no field that holds the match, so a caller cannot print it by accident. `redactText` today returns early when the text holds none of `? @ # ;`; the mask must still run on such text, behind its own cheap pre-test (one regex of the seven literal prefixes).

- [ ] **Step 1: Write the failing tests** in `packages/core/test/secret-shapes.test.ts`. Build the strings exactly as the design table does:

```ts
const pem = (word: string): string => [`-----BEGIN`, word, 'KEY-----'].join(' ');
const TRIGGERS: Array<[SecretKind, string, string]> = [
  ['pem-private-key', `${pem('RSA PRIVATE')}\n${'MIIB'.repeat(12)}\n${pem('RSA PRIVATE').replace('BEGIN', 'END')}`, 'PEM private key ----…REDACTED'],
  ['aws-access-key-id', 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8', 'AWS access key id AKIA…REDACTED'],
  ['github-token', 'gh' + 'p_' + 'a1B2'.repeat(9), 'GitHub token ghp_…REDACTED'],
  ['stripe-live-secret-key', 'sk' + '_live_' + 'a1B2'.repeat(6), 'Stripe live secret key sk_l…REDACTED'],
  ['slack-token', 'xo' + 'xb-' + '1234567890-abcdefghij', 'Slack token xoxb…REDACTED'],
  ['google-api-key', 'AI' + 'za' + 'a1B2_'.repeat(7), 'Google API key AIza…REDACTED'],
  ['jwt', ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.'), 'JWT eyJa…REDACTED'],
];
const MUST_NOT: string[] = [
  pem('PUBLIC'),
  'AK' + 'IA' + 'A1B2C3D4E5F6G7H',
  ('AK' + 'IA' + 'A1B2C3D4E5F6G7H8').toLowerCase(),
  'gh' + 'p_' + 'a1B2'.repeat(8),
  'pk' + '_live_' + 'a1B2'.repeat(6),
  'pk' + '_test_' + 'a1B2'.repeat(6),
  'sk' + '_test_' + 'a1B2'.repeat(6),
  'xo' + 'xb-' + '12345',
  'AI' + 'za' + 'a1B2_'.repeat(6),
  ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.'),
];

it.each(TRIGGERS)('finds a %s and shows only its kind and first 4 characters', (kind, secret, shown) => {
  expect(findSecrets(`before ${secret} after`)).toEqual([{ kind, label: shown.split(' ').slice(0, -1).join(' '), shown }]);
});

it.each(TRIGGERS)('masks a %s in running text and leaves the rest', (_kind, secret) => {
  const masked = maskSecrets(`before ${secret} after`);
  expect(masked).toBe(`before ${secret.slice(0, 4)}…REDACTED after`);
  expect(maskSecrets(masked)).toBe(masked);
});

it.each(MUST_NOT)('leaves %j alone', (text) => {
  expect(findSecrets(text)).toEqual([]);
  expect(maskSecrets(`a ${text} b`)).toBe(`a ${text} b`);
});

it('masks the whole body of a private key block, not only its first line', () => {
  const [, block] = TRIGGERS[0];
  expect(maskSecrets(block)).toBe('----…REDACTED');
});

it('narrows to the kinds asked for', () => {
  const text = `${TRIGGERS[1][1]} ${TRIGGERS[6][1]}`;
  expect(findSecrets(text, { kinds: ['jwt'] }).map((h) => h.kind)).toEqual(['jwt']);
});

it('leaves out a secret whose exact text is also in the exempt text, and only that one', () => {
  const documented = TRIGGERS[1][1];
  const other = 'AK' + 'IA' + 'Z9Y8X7W6V5U4T3S2';
  expect(findSecrets(`a ${documented} b ${other}`, { exempt: `<pre>${documented}</pre>` }).map((h) => h.shown)).toEqual(['AWS access key id AKIA…REDACTED']);
  expect(findSecrets(`a ${documented} b`, { exempt: `<pre>${documented}</pre>` })).toEqual([]);
  expect(findSecrets(`a ${documented} b`, { exempt: 'no secret here' })).toHaveLength(1); // positive control
});

// property: whatever surrounds a secret, no more than its first 4 characters survives.
// The neighbours are drawn from an alphabet that cannot spell the first 5 characters of any trigger.
const plain = fc.stringMatching(/^[ a-z.,:]*$/);
test.prop([fc.constantFrom(...TRIGGERS), plain, plain])('never leaves more than 4 characters of a secret', ([, secret], before, after) => {
  const out = maskSecrets(`${before} ${secret} ${after}`) + findSecrets(`${before} ${secret} ${after}`).map((h) => h.shown).join('');
  expect(out).not.toContain(secret.slice(0, SHOWN_CHARS + 1));
});

it.each([
  ['xo' + 'xb-'], ['eyJ'], ['AK' + 'IA'], [pem('PRIVATE')], ['sk' + '_live_'],
])('reads 200,000 characters of repeated %j in linear time', (unit) => {
  const text = unit.repeat(Math.ceil(200_000 / unit.length));
  const started = performance.now();
  maskSecrets(text);
  expect(performance.now() - started).toBeLessThan(2000); // quadratic work takes minutes here; the margin is far above 1 s of noise
});
```

(The property's `before` and `after` are separated from the secret by spaces so a random neighbour cannot extend or break the token; say so in a comment. The `pem('PRIVATE')` unit in the last table is a header with no body, which is not a key.)

In `packages/core/test/redact.test.ts` add: `redactText` masks an AWS-shaped string in text that holds none of `? @ # ;`; `redactText('/a?data=' + jwt)` gives `/a?data=eyJa…REDACTED`; `redactText('/a?token=' + jwt)` still gives `/a?token=REDACTED`; `redactDeep` masks a shape inside a nested `details` object; `isSensitiveQueryName` is true for `api_key`, `access_token`, `X-Amz-Signature` and `%74oken`, and false for `page` and `q`.

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test/secret-shapes.test.ts`. Expected: the import fails.
- [ ] **Step 3: Write the code.** The shapes, `findSecrets`, `maskSecrets`; the `redactText` change; the exports from `packages/core/src/index.ts` (`SECRET_SHAPES`, `findSecrets`, `maskSecrets`, `isSensitiveQueryName`, the types).
- [ ] **Step 4: Run and see them pass.** `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test/secret-shapes.test.ts`, then `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test/redact.test.ts`, then `npx -y pnpm@12.23.0 test`. `redactText` now changes more text than before: an existing test that holds a JWT-shaped or key-shaped sample may fail. For each one, the masked output is the right one; update the expected string and say so in the commit body. If a linear-time row fails, fix the pattern (a lookbehind that stops a start inside a run), never the bound.
- [ ] **Step 5: Mutation proof.** `npx -y pnpm@12.23.0 mutate`. Triage the survivors in `secret-shapes.ts`; a surviving quantifier bound (`{16}`, `{35}`, `{36,255}`, `{24,}`, `{10,}`) means a boundary row is missing: add it.
- [ ] **Step 6: Decision.** **D283**: the shapes live in `core`; `redactText` masks them everywhere; the table of patterns with its trigger and must-not; first 4 characters shown; JWT is a URL shape, not a page shape; public-by-design keys (a Google browser key, a Firebase config) still fire `secret-in-page` and are suppressed by `secret-in-page google-api-key` in the spec; screenshots and traces show the page as it is and are not masked.
- [ ] **Step 7: Commit.**

```bash
git add packages/core/src/secret-shapes.ts packages/core/src/redact.ts packages/core/src/index.ts packages/core/test/secret-shapes.test.ts packages/core/test/redact.test.ts stryker.config.json docs/DECISIONS.md
git commit -m "feat(core): secret shapes, masked by redactText in every output"
```

---

## Task 4: `'security'` in the unions, the context, the report schema

**Files:**
- Create: `packages/core/src/security.ts`, `packages/core/test/security-grouping.test.ts`
- Modify: `packages/core/src/types.ts` (`CheckId`, `CheckContext.security?`, `RunPlan.security?`), `packages/core/src/report-schema.ts` (the `source` enum), `packages/core/src/page-pass.ts` (`PagePassInput.security?`, the context in `startAttempt`), `packages/core/src/run.ts` (`runJob` passes `plan.security`), `packages/core/src/index.ts`, `docs/report-schema.md`, `docs/DECISIONS.md` (D280)

**Interfaces:**
- Consumes: `SecurityRuleId`, `SecurityRuleSwitches` (Task 1); `SecretKind` (Task 3).
- Produces:

```ts
// packages/core/src/security.ts
/** What the `security` check is told about the run. Absent means every rule is on. */
export interface SecurityContext { readonly rules: SecurityRuleSwitches }
export interface SecurityFindingDetails {
  ruleId: SecurityRuleId;
  /** What a `checks.security.ignore` glob is matched against: a header id, a cookie name, a host and path, a secret kind. */
  subject: string;
  /** `secret-in-page` and the JWT case of `secret-in-url`. */
  kind?: SecretKind;
  /** `cookie-flags`: the flags the cookie lacks, of `Secure`, `HttpOnly`, `SameSite`. */
  missing?: string[];
  devServer: boolean;
}
// CheckId gains 'security'; CheckContext.security?: SecurityContext; PagePassInput.security?: SecurityContext; RunPlan.security?: SecurityContext
```

- [ ] **Step 1: Write the failing test** in `packages/core/test/security-grouping.test.ts` (model the input on `packages/core/test/report-builder-details.test.ts`): build a report from two page results, routes `/a` and `/b`, each with one raw finding `{ checkId: 'security', severity: 'low', gating: false, message: 'missing-headers: the document response has no Referrer-Policy header', target: 'referrer-policy', details: { ruleId: 'missing-headers', subject: 'referrer-policy', devServer: false } }`, plus on `/a` a second one with target `x-content-type-options`.

```ts
const sec = report.findings.filter((f) => f.source === 'security');
expect(sec.map((f) => [f.route, f.target])).toEqual([['/a', 'referrer-policy'], ['/a', 'x-content-type-options'], ['/b', 'referrer-policy']]);
const [a1, a2, b1] = sec;
expect(a1.groupKey).toBe(b1.groupKey);            // one row per fix across routes
expect(a1.groupKey).not.toBe(a2.groupKey);        // another header is another fix
expect(a1.fingerprint).not.toBe(b1.fingerprint);  // a baseline entry is per route
expect(sec.every((f) => f.gating === false)).toBe(true);
// built twice from the same input, the fingerprints are the same
expect(buildAgain().findings.map((f) => f.fingerprint)).toEqual(report.findings.map((f) => f.fingerprint));
```

Sort the expectation the way `buildReport` sorts; if its order differs, compare sorted arrays.

- [ ] **Step 2: Run and see it fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test/security-grouping.test.ts`. Expected: `ReportSchema.parse` rejects `source: 'security'` (or the type of `checkId` does not compile).
- [ ] **Step 3: Write the code.** The union and enum values; `security.ts`; the optional context through `RunPlan`, `runJob`, `PagePassInput` and `startAttempt`, each exactly where `perf` goes today (`...(input.security ? { security: input.security } : {})`). Then `npx -y pnpm@12.23.0 typecheck`: every exhaustive `switch` or `Record<CheckId, …>` is named by the compiler; give each the value that `perf` has unless the place is a list of gating checks (`packages/report/src/junit.ts` `PAGE_CHECKS` stays as it is: JUnit lists gating findings only).
- [ ] **Step 4: Run and see it pass.** The same test, then `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test`.
- [ ] **Step 5: Docs.** `docs/report-schema.md`: `security` in the list of check ids (line 12), the `details` keys of a security finding (`ruleId`, `subject`, `kind`, `missing`, `devServer`), and under Migration notes, after the perf note (line 57): "`findings[].source` gains `'security'` (value added). `schemaVersion` stays 1, as for `perf`: a reader with a closed list of sources must accept the new value." `docs/DECISIONS.md`, under the heading Task 1 added, **D280**: the ninth check, advisory, `listener: false`, seven rule ids owned by `@smokejumper/spec`, `schemaVersion` 1, no new tab in `report.html`.
- [ ] **Step 6: Commit.**

```bash
git add packages/core/src/security.ts packages/core/src/types.ts packages/core/src/report-schema.ts packages/core/src/page-pass.ts packages/core/src/run.ts packages/core/src/index.ts packages/core/test/security-grouping.test.ts docs/report-schema.md docs/DECISIONS.md
git commit -m "feat(core): security as a check id and report source, grouped one row per fix"
```

---

## Task 5: The header-backed rules, pure

`missing-headers`, `cookie-flags`, `open-cors`, `server-disclosure` as functions over plain facts. No Playwright here.

**Files:**
- Create: `packages/checks/src/security-audits.ts`, `packages/checks/test/security-audits.test.ts`
- Modify: `stryker.config.json` (`mutate` gains `packages/checks/src/security-audits.ts`), `docs/DECISIONS.md` (D284, D285)

**Interfaces:**
- Consumes: `SecurityRuleId` (Task 1); `Severity`, `SecretKind` (`@smokejumper/core`).
- Produces:

```ts
export interface SecurityIssue {
  ruleId: SecurityRuleId;
  severity: Severity;
  /** Route-free and value-free; see the targets table. */
  target: string;
  subject: string;
  message: string;
  /** Extra `details` keys: `kind`, `missing`. */
  extra?: { kind?: SecretKind; missing?: string[] };
}
export interface HeaderEntry { readonly name: string; readonly value: string } // what response.headersArray() gives

/** The facts of the document response. Built by `documentFacts`; holds two values only, both policy text, never a credential. */
export interface DocumentFacts { readonly names: ReadonlySet<string>; readonly csp: string | null; readonly contentTypeOptions: string | null }
export function documentFacts(headers: readonly HeaderEntry[]): DocumentFacts;
export function auditDocumentHeaders(doc: DocumentFacts, page: { isHttps: boolean; devServer: boolean; metaCsp: boolean; metaReferrer: boolean }): SecurityIssue[];

/** A cookie as set: its name and which flags it has. The value is not kept. `null` for a line with no name. */
export interface CookieFacts { readonly name: string; readonly secure: boolean; readonly httpOnly: boolean; readonly sameSite: boolean; readonly deletes: boolean }
export function parseSetCookie(line: string): CookieFacts | null;
export function isSessionCookieName(name: string): boolean;
export function auditCookies(cookies: readonly CookieFacts[], isHttps: boolean): SecurityIssue[];

export interface CorsFacts { readonly subject: string; readonly allowOrigin: string | null; readonly allowCredentials: string | null }
export function corsFacts(headers: readonly HeaderEntry[], subject: string): CorsFacts | null; // null when the response has no Access-Control-Allow-Origin
export function auditCors(responses: readonly CorsFacts[]): SecurityIssue[];

/** The lower-case names of the headers of one response that disclose the server: `x-powered-by`, and `server` or `x-aspnet-version` with a version. */
export function disclosedHeaders(headers: readonly HeaderEntry[]): string[];
export function auditDisclosure(names: ReadonlySet<string>): SecurityIssue[];
```

**Rules:** header names are compared lower-cased. `headersArray()` may join a repeated header: `parseSetCookie` is given one cookie line; the session (Task 7) splits a joined `Set-Cookie` value on `\n`. Messages, exactly:

- `missing-headers: the document response has no Content-Security-Policy` (and `… has no clickjacking protection (frame-ancestors in the Content-Security-Policy, or X-Frame-Options)`, `… has no X-Content-Type-Options: nosniff`, `… has no Strict-Transport-Security`, `… has no Referrer-Policy`)
- `cookie-flags: the cookie "sid" is set without HttpOnly and SameSite` (flags in the order `Secure`, `HttpOnly`, `SameSite`, joined with `, ` and a final ` and `)
- `open-cors: /api/me answers Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true`
- `server-disclosure: responses carry an X-Powered-By header` (the canonical spelling of the name; never the value)

- [ ] **Step 1: Write the failing tests.** Table-driven, one `it.each` per function. The rows that carry the oracle:

```ts
const h = (pairs: Record<string, string>): HeaderEntry[] => Object.entries(pairs).map(([name, value]) => ({ name, value }));
const FULL = { 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=63072000' };
const PAGE = { isHttps: true, devServer: false, metaCsp: false, metaReferrer: false };
const targets = (issues: SecurityIssue[]): string[] => issues.map((i) => i.target);

it.each([
  ['every header present', FULL, PAGE, []],
  ['no header at all, https', {}, PAGE, ['content-security-policy', 'frame-protection', 'x-content-type-options', 'strict-transport-security', 'referrer-policy']],
  ['no header at all, http', {}, { ...PAGE, isHttps: false }, ['content-security-policy', 'frame-protection', 'x-content-type-options', 'referrer-policy']],
  ['a dev server skips CSP and HSTS', {}, { ...PAGE, devServer: true }, ['frame-protection', 'x-content-type-options', 'referrer-policy']],
  ['a meta CSP counts for the CSP, not for frame-ancestors', { ...FULL, 'Content-Security-Policy': undefined }, { ...PAGE, metaCsp: true }, ['frame-protection']],
  ['X-Frame-Options stands in for frame-ancestors', { ...FULL, 'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY' }, PAGE, []],
  ['a CSP without frame-ancestors and no X-Frame-Options', { ...FULL, 'Content-Security-Policy': "default-src 'self'" }, PAGE, ['frame-protection']],
  ['a report-only CSP is not a CSP', { ...FULL, 'Content-Security-Policy': undefined, 'Content-Security-Policy-Report-Only': "default-src 'self'; frame-ancestors 'none'" }, PAGE, ['content-security-policy', 'frame-protection']],
  ['nosniff in another case with spaces', { ...FULL, 'X-Content-Type-Options': ' NoSniff ' }, PAGE, []],
  ['X-Content-Type-Options with another value', { ...FULL, 'X-Content-Type-Options': 'sniff' }, PAGE, ['x-content-type-options']],
  ['a meta referrer counts', { ...FULL, 'Referrer-Policy': undefined }, { ...PAGE, metaReferrer: true }, []],
  ['lower-case header names', Object.fromEntries(Object.entries(FULL).map(([k, v]) => [k.toLowerCase(), v])), PAGE, []],
])('missing-headers: %s', (_name, headers, page, expected) => {
  const present = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const issues = auditDocumentHeaders(documentFacts(h(present)), page);
  expect(targets(issues)).toEqual(expected);
  expect(issues.every((i) => i.ruleId === 'missing-headers' && i.severity === 'low' && i.subject === i.target)).toBe(true);
});

it.each([
  ['sid=v; Path=/', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false }],
  ['sid=v; Secure; HttpOnly; SameSite=Lax', { name: 'sid', secure: true, httpOnly: true, sameSite: true, deletes: false }],
  ['SID=v; secure; httponly; samesite=strict', { name: 'SID', secure: true, httpOnly: true, sameSite: true, deletes: false }],
  ['sid=; Max-Age=0', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true }],
  ['sid=v; Max-Age=-1', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true }],
  ['note=a=b; Path=/', { name: 'note', secure: false, httpOnly: false, sameSite: false, deletes: false }],
  ['=v', null],
  ['', null],
])('parseSetCookie(%j)', (line, facts) => {
  expect(parseSetCookie(line)).toEqual(facts);
});

it.each([
  ['session', true], ['JSESSIONID', true], ['next-auth.session-token', true], ['auth', true], ['id_token', true], ['jwt', true],
  ['sid', true], ['connect.sid', true], ['PHPSESSID', true], ['SID', true],
  ['sidebar_state', false], ['theme', false], ['inside', false], ['locale', false],
  ['csrftoken', false], ['XSRF-TOKEN', false], ['_csrf', false],
])('isSessionCookieName(%j) is %j', (name, expected) => {
  expect(isSessionCookieName(name)).toBe(expected);
});

const cookie = (name: string, flags: Partial<CookieFacts> = {}): CookieFacts => ({ name, secure: false, httpOnly: false, sameSite: false, deletes: false, ...flags });
it.each([
  ['a session cookie with no flag, https', [cookie('sid')], true, [['sid', ['Secure', 'HttpOnly', 'SameSite']]]],
  ['the same on http: Secure is not asked', [cookie('sid')], false, [['sid', ['HttpOnly', 'SameSite']]]],
  ['a session cookie with every flag', [cookie('sid', { secure: true, httpOnly: true, sameSite: true })], true, []],
  ['a plain cookie on https lacks only Secure', [cookie('theme')], true, [['theme', ['Secure']]]],
  ['a plain cookie on http', [cookie('theme')], false, []],
  ['a cookie being deleted', [cookie('sid', { deletes: true })], true, []],
  ['the same cookie set twice is one finding, with the flags missing on either', [cookie('sid', { httpOnly: true }), cookie('sid', { sameSite: true })], false, [['sid', ['HttpOnly', 'SameSite']]]],
])('cookie-flags: %s', (_name, cookies, isHttps, expected) => {
  const issues = auditCookies(cookies, isHttps);
  expect(issues.map((i) => [i.target, i.extra?.missing])).toEqual(expected);
  expect(issues.every((i) => i.ruleId === 'cookie-flags' && i.severity === 'medium')).toBe(true);
});

it('names the cookie and the flags, in order', () => {
  expect(auditCookies([cookie('sid')], true)[0]?.message).toBe('cookie-flags: the cookie "sid" is set without Secure, HttpOnly and SameSite');
});

it.each([
  ['* with credentials', { allowOrigin: '*', allowCredentials: 'true' }, ['/api/me']],
  ['* with credentials, other case', { allowOrigin: ' * ', allowCredentials: 'TRUE' }, ['/api/me']],
  ['* without credentials (a static asset)', { allowOrigin: '*', allowCredentials: null }, []],
  ['* with credentials: false', { allowOrigin: '*', allowCredentials: 'false' }, []],
  ['a named origin with credentials (an allow-list)', { allowOrigin: 'https://app.example.test', allowCredentials: 'true' }, []],
])('open-cors: %s', (_name, facts, expected) => {
  const issues = auditCors([{ subject: '/api/me', ...facts }]);
  expect(targets(issues)).toEqual(expected);
  expect(issues.every((i) => i.ruleId === 'open-cors' && i.severity === 'medium')).toBe(true);
});

it.each([
  [{ 'X-Powered-By': 'Express' }, ['x-powered-by']],
  [{ Server: 'nginx/1.25.3' }, ['server']],
  [{ Server: 'cloudflare' }, []],
  [{ Server: 'Microsoft-IIS/10.0', 'X-AspNet-Version': '4.0.30319', 'X-Powered-By': 'ASP.NET' }, ['server', 'x-aspnet-version', 'x-powered-by']],
  [{ 'Content-Type': 'text/html; charset=utf-8', Date: 'Tue, 15 Dec 2026 10:00:00 GMT' }, []],
])('disclosedHeaders(%j)', (headers, expected) => {
  expect(disclosedHeaders(h(headers)).sort()).toEqual(expected);
});

it('server-disclosure is one info finding per header name and never quotes a value', () => {
  const issues = auditDisclosure(new Set(['server', 'x-powered-by']));
  expect(issues.map((i) => [i.target, i.severity, i.message])).toEqual([
    ['server', 'info', 'server-disclosure: responses carry a Server header with a version number'],
    ['x-powered-by', 'info', 'server-disclosure: responses carry an X-Powered-By header'],
  ]);
});
```

A property test for the never-a-value rule: for any header value `v` of 8 or more characters drawn from `[a-z0-9]`, used as the value of `X-Powered-By`, of `Server` with `/1.2` appended, and of a cookie `sid`, no `message`, `target` or `subject` of any issue contains `v`.

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/checks/test/security-audits.test.ts`. Expected: the import fails.
- [ ] **Step 3: Write the code.** Each function under 50 lines; the five header ids and their messages in one table constant.
- [ ] **Step 4: Run and see them pass.** The same command, then `npx -y pnpm@12.23.0 mutate` and triage the survivors of this file.
- [ ] **Step 5: Decisions.** **D284**: the targets table, `details.ruleId` and `details.subject`, one finding per cookie with the flags in the message, and the baseline limit. **D285**: how the four header rules decide (the bullet list of this plan), with the two readings of the spec said out loud: "any such cookie" means a session-like cookie, and the "echoes an `Origin` it was not sent" clause is not built, with the reason and the cost (a server that reflects any origin with credentials is not reported; a later version could probe with a second request, which the spec lists as a non-goal).
- [ ] **Step 6: Commit.**

```bash
git add packages/checks/src/security-audits.ts packages/checks/test/security-audits.test.ts stryker.config.json docs/DECISIONS.md
git commit -m "feat(checks): the header-backed security rules as pure audits"
```

---

## Task 6: The URL, page-text and mixed-content rules, pure

**Files:**
- Create: `packages/checks/src/security-content.ts`, `packages/checks/test/security-content.test.ts`
- Modify: `stryker.config.json` (`mutate` gains `packages/checks/src/security-content.ts`), `docs/DECISIONS.md` (D286)

**Interfaces:**
- Consumes: `SecurityIssue` (Task 5); `findSecrets`, `isSensitiveQueryName`, `redactText` (Task 3).
- Produces:

```ts
export const MIN_CREDENTIAL_CHARS = 16;
export function auditRequestUrls(urls: readonly string[], scope: { pageOrigin: string; apiOrigins: readonly string[] }): SecurityIssue[];

export const MAX_SCANNED_HTML_CHARS = 2_000_000;
export const MAX_CONSOLE_MESSAGES = 500;
/** `ignoredText`: the text of the marked `code` and `pre` blocks; a secret that also stands there is exempt in `html` and in the console. */
export function auditPageText(sources: { html: string; consoleTexts: readonly string[]; ignoredText?: string }): SecurityIssue[];

export interface MixedFacts { readonly pageUrl: string; readonly subresources: readonly string[]; readonly formActions: readonly string[]; readonly requests: readonly string[] }
export function auditMixedContent(facts: MixedFacts): SecurityIssue[];
```

**Rules:** a URL that does not parse is skipped, never thrown on. Messages, exactly:

- `secret-in-url: a request to maps.example.test carries the credential parameter "api_key" (https://maps.example.test/pixel?api_key=REDACTED)`
- `secret-in-url: a request to api.example.test carries a JWT eyJa…REDACTED in the parameter "data" (https://api.example.test/t?data=eyJa…REDACTED)`; for a JWT in the path, `… carries a JWT eyJa…REDACTED in its path (…)`
- `secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED`; for a console message, `secret-in-page: a console message holds a …`. When both hold the same kind, one finding, the HTML wording.
- `mixed-content: this https page loads http://cdn.example.test/app.js`; `mixed-content: a form on this https page posts to http://forms.example.test/submit`

The URL in a message goes through `redactText`, which after Task 3 masks both the named parameter and any shape.

- [ ] **Step 1: Write the failing tests.** Build secrets with the Task 3 expressions; never paste one.

```ts
const jwt = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');
const value = 'fixturevalue' + '0123456789'; // 22 token characters, not a secret shape
const scope = { pageOrigin: 'https://app.example.test', apiOrigins: ['https://api.example.test'] };
const targets = (issues: SecurityIssue[]): string[] => issues.map((i) => i.target);

it.each([
  ['a credential parameter to a third party', [`https://maps.example.test/pixel?api_key=${value}`], ['maps.example.test api_key']],
  ['the same parameter to the page origin', [`https://app.example.test/a?api_key=${value}`], []],
  ['the same parameter to an apiOrigins host', [`https://api.example.test/a?api_key=${value}`], []],
  ['a value of 15 characters', [`https://maps.example.test/p?api_key=${value.slice(0, 15)}`], []],
  ['a value of exactly 16 characters', [`https://maps.example.test/p?api_key=${value.slice(0, 16)}`], ['maps.example.test api_key']],
  ['an empty value', ['https://maps.example.test/p?api_key='], []],
  ['a search phrase under a name with "key" in it', ['https://search.example.test/?keyword=red+running+shoes+size+ten'], []],
  ['code and state to a third party', [`https://idp.example.test/cb?code=${value}&state=${value}`], []],
  ['a harmless name', [`https://maps.example.test/p?page=${value}`], []],
  ['a JWT under a harmless name, third party', [`https://t.example.test/t?data=${jwt}`], ['t.example.test data']],
  ['a JWT to the page origin', [`https://app.example.test/t?data=${jwt}`], ['app.example.test data']],
  ['a JWT in the path', [`https://t.example.test/v/${jwt}/x`], ['t.example.test jwt']],
  ['a JWT as code on the redirect back to the app', [`https://app.example.test/cb?code=${jwt}&state=${jwt}`], []],
  ['the same URL twice is one finding', [`https://maps.example.test/p?api_key=${value}`, `https://maps.example.test/q?api_key=${value}`], ['maps.example.test api_key']],
  ['a URL that does not parse', ['http://[bad', 'not a url'], []],
])('secret-in-url: %s', (_name, urls, expected) => {
  const issues = auditRequestUrls(urls, scope);
  expect(targets(issues)).toEqual(expected);
  expect(issues.every((i) => i.ruleId === 'secret-in-url' && i.severity === 'high')).toBe(true);
  for (const i of issues) for (const text of [i.message, i.target, i.subject]) {
    expect(text).not.toContain(value.slice(0, 16));
    expect(text).not.toContain(jwt.slice(0, 5));
  }
});

it('says which parameter and shows the URL redacted', () => {
  expect(auditRequestUrls([`https://maps.example.test/pixel?api_key=${value}`], scope)[0]?.message).toBe(
    'secret-in-url: a request to maps.example.test carries the credential parameter "api_key" (https://maps.example.test/pixel?api_key=REDACTED)',
  );
});

const aws = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
it.each([
  ['an AWS key id in the HTML', { html: `<p>${aws}</p>`, consoleTexts: [] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
  ['the same in a console message', { html: '<p>ok</p>', consoleTexts: [`key ${aws}`] }, [['aws-access-key-id', 'secret-in-page: a console message holds an AWS access key id AKIA…REDACTED']]],
  ['in both: one finding, the HTML wording', { html: aws, consoleTexts: [aws] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
  ['twice in the HTML: one finding', { html: `${aws} ${aws}`, consoleTexts: [] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
  ['a publishable key and a test-mode key', { html: 'pk' + '_live_' + 'a1B2'.repeat(6) + ' ' + 'sk' + '_test_' + 'a1B2'.repeat(6), consoleTexts: [] }, []],
  ['a JWT is not a page shape', { html: jwt, consoleTexts: [jwt] }, []],
  ['a documented example that a framework repeats in an inline script', { html: `<script>push("${aws}")</script>`, consoleTexts: [], ignoredText: `example: ${aws}` }, []],
  ['another secret beside a documented one is still reported', { html: `${aws} ${'AK' + 'IA' + 'Z9Y8X7W6V5U4T3S2'}`, consoleTexts: [], ignoredText: aws }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
])('secret-in-page: %s', (_name, sources, expected) => {
  expect(auditPageText(sources).map((i) => [i.target, i.message])).toEqual(expected);
});

it('finds each of the six page kinds, one finding per kind, in the order of SECRET_SHAPES', () => {
  // PAGE_TRIGGERS: the six page rows of the Task 3 table, joined with spaces
  expect(targets(auditPageText({ html: PAGE_TRIGGERS.join(' '), consoleTexts: [] }))).toEqual(
    ['pem-private-key', 'aws-access-key-id', 'github-token', 'stripe-live-secret-key', 'slack-token', 'google-api-key'],
  );
});

const mixed = (over: Partial<MixedFacts>): MixedFacts => ({ pageUrl: 'https://app.example.test/a', subresources: [], formActions: [], requests: [], ...over });
it.each([
  ['an http script on an https page', mixed({ subresources: ['http://cdn.example.test/app.js?v=1'] }), ['cdn.example.test/app.js']],
  ['an http form action', mixed({ formActions: ['http://forms.example.test/submit'] }), ['form forms.example.test/submit']],
  ['an http request the browser reported', mixed({ requests: ['http://api.example.test/v1/x'] }), ['api.example.test/v1/x']],
  ['the same resource in the DOM and in the requests is one finding', mixed({ subresources: ['http://cdn.example.test/a.js'], requests: ['http://cdn.example.test/a.js'] }), ['cdn.example.test/a.js']],
  ['the page itself is http', mixed({ pageUrl: 'http://localhost:3000/a', subresources: ['http://cdn.example.test/app.js'] }), []],
  ['https resources', mixed({ subresources: ['https://cdn.example.test/app.js'], formActions: ['https://app.example.test/submit'] }), []],
  ['http loopback resources', mixed({ subresources: ['http://localhost:3000/a.js', 'http://127.0.0.1:3000/b.js', 'http://[::1]:3000/c.js'] }), []],
  ['data and blob URLs', mixed({ subresources: ['data:image/png;base64,AAAA', 'blob:https://app.example.test/1'] }), []],
])('mixed-content: %s', (_name, facts, expected) => {
  const issues = auditMixedContent(facts);
  expect(targets(issues)).toEqual(expected);
  expect(issues.every((i) => i.ruleId === 'mixed-content' && i.severity === 'high')).toBe(true);
});
```

Also: an HTML of `MAX_SCANNED_HTML_CHARS + 100` characters with the AWS string in its last 50 gives no finding, and with it in the first 50 gives one (the cap is real and says where it cuts); `consoleTexts` of 501 entries with the string only in the last gives none.

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit packages/checks/test/security-content.test.ts`. Expected: the import fails.
- [ ] **Step 3: Write the code.**
- [ ] **Step 4: Run and see them pass.** The same command, then `npx -y pnpm@12.23.0 mutate` and triage this file.
- [ ] **Step 5: Decision.** **D286**: how the three content rules decide: the token-like value test and why (the name list holds `key` and `code` as substrings, so `keyword` and `postcode` are "credential names"; over-redaction is harmless, over-reporting at `high` is not); `code` and `state` exempt by exact name; the DOM, not the served bytes, is what is scanned, so `data-smokejumper-ignore` can be honoured, at the cost of a secret the page removes before load ends; a secret whose exact text stands in a marked block is exempt on the whole page, because frameworks repeat rendered text in inline scripts (the measurement on the built fixture), with the multi-line limit; the 2 MB and 500-message caps; loopback `http:` is not mixed content; DOM attributes are the source of truth for mixed content because the browser upgrades or blocks the request before it can be seen.
- [ ] **Step 6: Commit.**

```bash
git add packages/checks/src/security-content.ts packages/checks/test/security-content.test.ts stryker.config.json docs/DECISIONS.md
git commit -m "feat(checks): the URL, page-text and mixed-content security rules as pure audits"
```

---

## Task 7: The session, with the four header-backed rules in a browser

The plugin exists after this task but is **not** in `defaultChecks` (Task 10), so nothing else changes yet.

**Files:**
- Create: `packages/checks/src/security.ts`, `packages/checks/test/security.browser.test.ts`, and in `packages/checks/test/fixtures/pages/security/`: `trigger-missing-headers.html`, `clean-missing-headers.html`, `clean-meta-csp.html`, `trigger-cookie-flags.html`, `clean-cookie-flags.html`, `trigger-open-cors.html`, `clean-open-cors.html`, `trigger-server-disclosure.html`, `clean-server-disclosure.html`
- Modify: `packages/checks/src/index.ts` (export `security`; `defaultChecks` unchanged), `packages/checks/test/helpers.ts` (`RunOptions.security?: SecurityContext`, passed like `perf`), `docs/DECISIONS.md` (D287)

**Interfaces:**
- Consumes: Task 5 audits; `SecurityContext`, `SecurityFindingDetails`, `CheckPlugin`, `CheckSession`, `CheckContext`, `RawFinding` (`@smokejumper/core`); `parseSecurityPattern`, `matchesPathGlobs`, `SECURITY_RULES`, `Suppression` (`@smokejumper/spec`).
- Produces:

```ts
// packages/checks/src/security.ts
export const HEADER_SETTLE_MS = 5000;
/** Advisory security rules over the responses and the loaded page of one page pass. Never gating, never throws. */
export const security: CheckPlugin; // { id: 'security', listener: false, create }
```

**Rules:**
- `setup` registers `page.on('response', …)`. A response is read only when `new URL(response.url()).origin` is `ctx.origin` or in `ctx.apiOrigins`. One `await response.headersArray()` per such response, inside a tracked promise; the handler itself is synchronous and never throws.
- From each array, keep only: `parseSetCookie` facts (page origin only; a joined value is split on `\n`), `corsFacts` (subject: the pathname for the page origin, `hostAndPath` for an API origin), `disclosedHeaders` (page origin only), and, when `response.request().isNavigationRequest()`, the request's frame is the main frame and the status is not 300 to 399, `documentFacts` (a later one replaces an earlier one).
- `collect` awaits the pending set, bounded by `HEADER_SETTLE_MS`, then reads the DOM (Task 8 adds to this read; here it returns `metaCsp` and `metaReferrer` only).
- `evaluate` runs the audits, drops the issues of rules that `ctx.security?.rules` switches off, keeps one issue per `(ruleId, target)`, sorts by `SECURITY_RULES` order then target, and maps each to a `RawFinding` with `checkId: 'security'`, `gating: false`, `details: { ruleId, subject, ...extra, devServer: ctx.devServer }` and `suppressedBy` from the first `ctx.suppressions` entry whose rule is the issue's and whose glob, if any, matches the subject (`matchesPathGlobs([glob], subject, { nocase: true })`).
- Any failure (a header read, the DOM read) is a line in `warnings()`, never a throw.
- With no document facts (the navigation failed, the page landed on a sign-in page so `collect` never ran, or the document's header read timed out) there is no `missing-headers` finding: nothing is claimed about a response that was not read. Only the timeout adds a warning.
- The test file creates its servers with no default headers of their own. Task 10 makes the shared helper send document headers by default; this file then passes `documentHeaders: false` to `createEnv` and to its second server (said again there), because `served()` merges with headers already set.

Fixture pages are plain, valid HTML (`<!doctype html>`, `lang`, a title, one `h1`). The headers come from route handlers in the test file, which read the file and set headers:

```ts
const file = (name: string): Promise<string> => readFile(join(pagesDir, 'security', name), 'utf8');
const SAFE = { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
/** A fixture page served with exactly these headers (a `set-cookie` array gives separate header lines). */
const served = (name: string, headers: Record<string, string | string[]> = {}): RouteHandler => async (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(await file(name));
};
```

- [ ] **Step 1: Write the failing tests.** One server (`createEnv({ routes })`) for the file. `VALUE` is a string that must appear in no output: `const VALUE = 'sjheadervalue' + '0123456789';`.

```ts
const routes = {
  '/trigger-missing-headers': served('trigger-missing-headers.html'),
  '/clean-missing-headers': served('clean-missing-headers.html', SAFE),
  '/clean-meta-csp': served('clean-meta-csp.html', { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' }),
  '/trigger-cookie-flags': served('trigger-cookie-flags.html', { ...SAFE, 'set-cookie': [`sid=${VALUE}; Path=/trigger-cookie-flags`, `auth_token=${VALUE}; Path=/trigger-cookie-flags; HttpOnly`] }),
  '/clean-cookie-flags': served('clean-cookie-flags.html', { ...SAFE, 'set-cookie': [`sid=${VALUE}; Path=/clean-cookie-flags; HttpOnly; SameSite=Lax`, `theme=dark; Path=/clean-cookie-flags`, `old=; Max-Age=0; Path=/clean-cookie-flags`] }),
  '/trigger-open-cors': served('trigger-open-cors.html', { ...SAFE, 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' }),
  '/clean-open-cors': served('clean-open-cors.html', { ...SAFE, 'access-control-allow-origin': '*' }),
  '/trigger-server-disclosure': served('trigger-server-disclosure.html', { ...SAFE, 'x-powered-by': VALUE, server: `${VALUE}/1.2.3` }),
  '/clean-server-disclosure': served('clean-server-disclosure.html', { ...SAFE, server: 'cloudflare' }),
};
const rows = (r: PagePassResult) => r.findings.map((f) => [f.details?.ruleId, f.target, f.severity, f.gating]);

it.each([
  ['/trigger-missing-headers', [
    ['missing-headers', 'content-security-policy', 'low', false],
    ['missing-headers', 'frame-protection', 'low', false],
    ['missing-headers', 'referrer-policy', 'low', false],
    ['missing-headers', 'x-content-type-options', 'low', false],
  ]],
  ['/trigger-cookie-flags', [
    ['cookie-flags', 'auth_token', 'medium', false],
    ['cookie-flags', 'sid', 'medium', false],
  ]],
  ['/trigger-open-cors', [['open-cors', '/trigger-open-cors', 'medium', false]]],
  ['/trigger-server-disclosure', [
    ['server-disclosure', 'server', 'info', false],
    ['server-disclosure', 'x-powered-by', 'info', false],
  ]],
])('%s gives exactly its findings', async (path, expected) => {
  const result = await env.run({ path, checks: [security] });
  expect(rows(result)).toEqual(expected);
  expect(result.findings.every((f) => f.checkId === 'security')).toBe(true);
  expect(result.warnings).toEqual([]);
  expect(result.page.incomplete).toBeUndefined();
});

// each clean page has its trigger above as the positive control
it.each(['/clean-missing-headers', '/clean-cookie-flags', '/clean-open-cors', '/clean-server-disclosure'])('%s gives no finding', async (path) => {
  const result = await env.run({ path, checks: [security] });
  expect(result.findings).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.page.incomplete).toBeUndefined();
});

it('a meta CSP counts for the CSP and not for frame-ancestors: with X-Frame-Options the page is clean, without it only frame-protection is reported', async () => {
  expect(rows(await env.run({ path: '/clean-meta-csp', checks: [security] }))).toEqual([]);
  // '/meta-csp-no-xfo': the same file without the x-frame-options header
  expect(rows(await env.run({ path: '/meta-csp-no-xfo', checks: [security] }))).toEqual([['missing-headers', 'frame-protection', 'low', false]]);
});

it('a dev server is not asked for a CSP', async () => {
  const result = await env.run({ path: '/trigger-missing-headers', checks: [security], devServer: true });
  expect(result.findings.map((f) => f.target)).toEqual(['frame-protection', 'referrer-policy', 'x-content-type-options']);
});

it('no header value and no cookie value reaches a finding, a warning or the request log', async () => {
  const cookies = await env.run({ path: '/trigger-cookie-flags', checks: [security] });
  const headers = await env.run({ path: '/trigger-server-disclosure', checks: [security] });
  for (const result of [cookies, headers]) {
    expect(result.findings.length).toBeGreaterThan(0); // positive control: the values were read
    expect(JSON.stringify([result.findings, result.warnings])).not.toContain(VALUE);
    expect(await readFile(join(result.runDir, 'requests', 'test@1440.json'), 'utf8')).not.toContain(VALUE);
  }
  expect(cookies.findings.map((f) => f.message)).toEqual([
    'cookie-flags: the cookie "auth_token" is set without SameSite',
    'cookie-flags: the cookie "sid" is set without HttpOnly and SameSite',
  ]);
});

it('a rule switched off reports nothing and the other rules still report', async () => {
  const rules = { ...DEFAULT_SECURITY_RULES, 'server-disclosure': false };
  expect(rows(await env.run({ path: '/trigger-server-disclosure', checks: [security], security: { rules } }))).toEqual([]);
  expect(rows(await env.run({ path: '/trigger-open-cors', checks: [security], security: { rules } }))).toHaveLength(1);
});

it('a spec entry suppresses by rule and subject glob, case ignored, and leaves the rest', async () => {
  const checksConfig = { security: { ignore: ['missing-headers Referrer-*', 'cookie-flags theme'] } };
  const result = await env.run({ path: '/trigger-missing-headers', checks: [security], checksConfig });
  expect(result.findings.map((f) => [f.target, f.suppressedBy?.pattern])).toEqual([
    ['content-security-policy', undefined],
    ['frame-protection', undefined],
    ['referrer-policy', 'missing-headers Referrer-*'],
    ['x-content-type-options', undefined],
  ]);
});

it('headers of another origin are never read: a third-party response with X-Powered-By is not reported', async () => {
  // a second loopback server (another port is another origin) serves an image with x-powered-by; the page embeds it
  const result = await env.run({ path: '/embeds-other-origin', checks: [security] });
  expect(result.findings).toEqual([]);
  // positive control: with that origin as an apiOrigins entry and ACAO * plus credentials, open-cors reports it by host and path
  const api = await env.run({ path: '/embeds-other-origin', checks: [security], apiOrigins: [other.url] });
  expect(api.findings.map((f) => [f.details?.ruleId, f.target])).toEqual([['open-cors', `127.0.0.1:${other.port}/pixel.png`]]);
});

it('the document is the page the browser ends on, not the redirect that led there', async () => {
  // '/moved' answers 302 to '/clean-missing-headers' with no security header of its own
  const result = await env.run({ path: '/moved', checks: [security] });
  expect(result.findings).toEqual([]);
  // positive control: a redirect to the bare page reports that page's four headers
  expect((await env.run({ path: '/moved-to-bare', checks: [security] })).findings).toHaveLength(4);
});

it('the same page gives the same targets on a second pass', async () => {
  const first = await env.run({ path: '/trigger-missing-headers', checks: [security] });
  const second = await env.run({ path: '/trigger-missing-headers', checks: [security] });
  expect(second.findings.map((f) => f.target)).toEqual(first.findings.map((f) => f.target));
});
```

The shape of `checksConfig` entries (a plain string or an object with `pattern`) is the one `checks.perf.ignore` takes in `packages/checks/test/perf.browser.test.ts`; copy it.

- [ ] **Step 2: Run and see them fail.** `pgrep -fl chrome-headless-shell` first. Then `npx -y pnpm@12.23.0 vitest run --project browser packages/checks/test/security.browser.test.ts`. Expected: the import of `security` fails.
- [ ] **Step 3: Write the code.** `SecuritySession` with small private methods (`onResponse`, `readHeaders`, `settle`, `toFinding`, `suppressionFor`); the plugin; the export.
- [ ] **Step 4: Run and see them pass.** The same command. Then the shuffle run: `npx -y pnpm@12.23.0 vitest run --project browser packages/checks/test/security.browser.test.ts --sequence.shuffle`.

  This task rests on one thing this plan did not try: that `response.headersArray()` returns `Set-Cookie` and the other headers of a response that went through `context.route(...)` with `route.fallback()` (every test context has `blockNonLoopback`). If the cookie rows fail because the array has no `set-cookie` entry, do not weaken the rows: stop and report, with the array you saw. The fallback to weigh with the lead is `response.headerValues('set-cookie')` or reading `set-cookie` through a CDP session.

- [ ] **Step 5: Mutation proof for the scoping rule.** Remove the origin test in `onResponse`, see the "another origin" test fail, restore.
- [ ] **Step 6: Decision.** **D287**: live reading with `headersArray()`, which origins, what is kept and what is dropped at once, the 5 s bound and the warning, `listener: false` and its cost (a sign-in flow's cookie is not seen; the page pass after it shows cookies set on navigation only).
- [ ] **Step 7: Commit.**

```bash
git add packages/checks/src/security.ts packages/checks/src/index.ts packages/checks/test/helpers.ts packages/checks/test/security.browser.test.ts packages/checks/test/fixtures/pages/security docs/DECISIONS.md
git commit -m "feat(checks): security check session with the header, cookie, CORS and disclosure rules"
```

---

## Task 8: The session's content rules, and an `https` page in a test

`secret-in-url`, `secret-in-page`, `mixed-content`, and the `https`-only halves of `cookie-flags` and `missing-headers`.

**Files:**
- Create: `packages/checks/src/security-dom.ts`, `test/helpers/https-front.ts`, and in `packages/checks/test/fixtures/pages/security/`: `trigger-secret-in-url.html`, `clean-secret-in-url.html`, `trigger-secret-in-page.html`, `clean-secret-in-page.html`, `trigger-mixed-content.html`, `clean-mixed-content.html`
- Modify: `packages/checks/src/security.ts`, `packages/checks/test/security.browser.test.ts`, `packages/checks/test/helpers.ts` (`RunOptions.https?: boolean`)

**Interfaces:**
- Consumes: Task 6 audits; `evalInPage` (`packages/checks/src/in-page.ts`); `blockNonLoopback` (`test/helpers/browser.ts`).
- Produces:

```ts
// packages/checks/src/security-dom.ts
export interface SecurityDomRead {
  /** The document as HTML with every code/pre[data-smokejumper-ignore] removed, cut at `maxChars`. */
  html: string;
  truncated: boolean;
  /** The text of the removed blocks, joined with newlines and cut at `maxChars`. */
  ignoredText: string;
  metaCsp: boolean;
  metaReferrer: boolean;
  /** Resolved URLs of script, img, stylesheet link, iframe, audio, video, source, object and embed. */
  subresources: string[];
  /** Resolved `action` of every form that has one. */
  formActions: string[];
}
/** Runs in the page. */
export function readSecurityDom(arg: { maxChars: number }): SecurityDomRead;

// test/helpers/https-front.ts
/**
 * Serves https://localhost:<port> in `context` from the plain loopback server on that port, with no certificate:
 * each request is fetched from http://127.0.0.1:<port> and fulfilled with its status, body and headers (every
 * Set-Cookie line kept, joined with "\n"). Register it after blockNonLoopback: the last route registered runs first.
 */
export function frontHttps(context: BrowserContext, port: number): Promise<void>;
```

With `https: true`, `env.run` navigates to `https://localhost:<port><path>` and its `onContext` is `blockNonLoopback` then `frontHttps`. `packages/core/test/run.browser.test.ts:64-105` has the same idea inside one test file (`tlsFront`); leave that file alone and do not share code with it in this task.

**Rules:** the fixture files hold no secret-shaped text. A trigger page gets its secret from the route handler, which replaces a `{{SECRET}}` placeholder in the file with a string built in the test. The in-page function takes its cap as an argument and returns plain data; the scan runs in Node.

- [ ] **Step 1: Write the failing tests** (added to the file of Task 7; `other` is the second loopback server, `aws`, `jwt` and `value` are built as in Task 6):

```ts
// trigger-secret-in-page.html: <p>{{SECRET}}</p> (the route puts the AWS-shaped string there), and an inline script that
//                              joins a GitHub-token-shaped string from parts and logs it:
//                              <script>console.log(["gh", "p_", "a1B2".repeat(9)].join(""))</script>
//                              so the HTML never holds that token whole and only the console message does
// clean-secret-in-page.html:   <pre data-smokejumper-ignore>{{SECRET}}</pre>, <code data-smokejumper-ignore>{{SECRET}}</code>,
//                              an inline <script>self.__payload = ["{{SECRET}}"]</script> (what a framework's hydration
//                              script does with rendered text), a publishable key and a test-mode key built by the route
it('secret-in-page reports each kind once, from the HTML and from the console, and never prints it', async () => {
  const result = await env.run({ path: '/trigger-secret-in-page', checks: [security] });
  expect(result.findings.map((f) => [f.target, f.severity, f.gating, f.message])).toEqual([
    ['aws-access-key-id', 'high', false, 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED'],
    ['github-token', 'high', false, 'secret-in-page: a console message holds a GitHub token ghp_…REDACTED'],
  ]);
  expect(JSON.stringify(result.findings)).not.toContain(aws.slice(0, 5));
  expect(result.warnings).toEqual([]);
});

it('a documentation block marked data-smokejumper-ignore, its copy in an inline script, a publishable key and a test-mode key are not secrets', async () => {
  const result = await env.run({ path: '/clean-secret-in-page', checks: [security] });
  expect(result.findings).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.page.incomplete).toBeUndefined();
});

it('the same shape in an unmarked pre is reported (the mark, not the tag, is what exempts it)', async () => {
  expect((await env.run({ path: '/unmarked-pre', checks: [security] })).findings.map((f) => f.target)).toEqual(['aws-access-key-id']);
});

// trigger-secret-in-url.html: <img> from `other` with ?api_key=<value>, and one with ?data=<jwt>
// clean-secret-in-url.html:   <img> from the page origin with ?api_key=<value>, one from `other` with ?api_key=short,
//                             and one from `other` with ?code=<value>&state=<value>
it('secret-in-url reports a credential parameter and a JWT sent to another origin, by host and parameter name', async () => {
  const result = await env.run({ path: '/trigger-secret-in-url', checks: [security] });
  const host = `127.0.0.1:${other.port}`;
  expect(result.findings.map((f) => [f.target, f.severity, f.gating])).toEqual([
    [`${host} api_key`, 'high', false],
    [`${host} data`, 'high', false],
  ]);
  const text = JSON.stringify(result.findings);
  expect(text).not.toContain(value);
  expect(text).not.toContain(jwt.slice(0, 5));
});

it('the same parameter to the page origin, a short value, and code and state are not reported', async () => {
  const result = await env.run({ path: '/clean-secret-in-url', checks: [security] });
  expect(result.findings).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.page.incomplete).toBeUndefined();
});

it('an apiOrigins host may be sent the parameter', async () => {
  const result = await env.run({ path: '/trigger-secret-in-url', checks: [security], apiOrigins: [other.url] });
  expect(result.findings.map((f) => f.target)).toEqual([`127.0.0.1:${other.port} data`]); // the JWT is reported on any origin
});

// trigger-mixed-content.html: <script src="http://cdn.example.test/app.js">, <img src="http://img.example.test/a.png">,
//                             <form action="http://forms.example.test/submit">
// clean-mixed-content.html:   <a href="http://localhost:3000/docs">, <a href="http://example.test/">, https and relative resources
describe('on an https page', () => {
  it('mixed-content reports the http script, image and form action, and not the anchors', async () => {
    const result = await env.run({ path: '/trigger-mixed-content', checks: [security], https: true });
    expect(result.findings.filter((f) => f.details?.ruleId === 'mixed-content').map((f) => [f.target, f.severity, f.gating])).toEqual([
      ['cdn.example.test/app.js', 'high', false],
      ['form forms.example.test/submit', 'high', false],
      ['img.example.test/a.png', 'high', false],
    ]);
  });

  it('a page with only http anchors has no mixed content', async () => {
    const result = await env.run({ path: '/clean-mixed-content', checks: [security], https: true });
    expect(result.findings.filter((f) => f.details?.ruleId === 'mixed-content')).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('a cookie without Secure and a response without HSTS are reported only here', async () => {
    const onHttps = await env.run({ path: '/https-plain-cookie', checks: [security], https: true }); // SAFE headers, Set-Cookie: theme=dark
    expect(onHttps.findings.map((f) => [f.details?.ruleId, f.target])).toEqual([
      ['cookie-flags', 'theme'],
      ['missing-headers', 'strict-transport-security'],
    ]);
    const onHttp = await env.run({ path: '/https-plain-cookie', checks: [security] });
    expect(onHttp.findings).toEqual([]);
  });
});

it('the same mixed page over http reports no mixed content', async () => {
  const result = await env.run({ path: '/trigger-mixed-content', checks: [security] });
  expect(result.findings.filter((f) => f.details?.ruleId === 'mixed-content')).toEqual([]);
});
```

The sort order inside one rule is by target; fix the expected order to what `evaluate` gives and keep it stable. Serve `/trigger-mixed-content` and `/clean-mixed-content` with the `SAFE` headers plus `strict-transport-security` so only the rule under test can fire.

- [ ] **Step 2: Run and see them fail.** `pgrep -fl chrome-headless-shell` first. `npx -y pnpm@12.23.0 vitest run --project browser packages/checks/test/security.browser.test.ts`. Expected: the new rows fail with empty findings (the rules are not wired) or `https` is an unknown option.
- [ ] **Step 3: Write the code.** `readSecurityDom`; `frontHttps`; in the session: `page.on('request')` collecting URLs (and which are main-frame navigations), `page.on('console')` collecting at most `MAX_CONSOLE_MESSAGES` texts, the DOM read in `collect`, the three audits in `evaluate`, `isHttps` from `new URL(page.url()).protocol` at `collect`, and the truncation warning.
- [ ] **Step 4: Run and see them pass.** The same command, then the shuffle run of the file.

  This task rests on two things this plan did not try. First, that a page fulfilled by `frontHttps` is a secure context whose responses give their fulfilled headers, `Set-Cookie` included, through `headersArray()`. Second, that Chromium still exposes the `http:` URLs in the DOM after it upgrades or blocks them. If the three `https` tests cannot be made to pass for the first reason, do not weaken them: stop and report. The `https` logic is still pinned by the unit rows of Tasks 5 and 6, so the lead may choose to ship with those rows only and say so in `docs/checks.md`; that is the lead's call, not the implementer's.

- [ ] **Step 5: Mutation proofs.** (1) Make `readSecurityDom` keep the ignored blocks, then separately make it return an empty `ignoredText`: the "documentation block" test fails each time. (2) Read `a[href]` as a subresource: the "only http anchors" test fails. Restore both.
- [ ] **Step 6: Commit.**

```bash
git add packages/checks/src/security-dom.ts packages/checks/src/security.ts packages/checks/test/helpers.ts packages/checks/test/security.browser.test.ts packages/checks/test/fixtures/pages/security test/helpers/https-front.ts
git commit -m "feat(checks): secret-in-url, secret-in-page and mixed-content in the security check"
```

---

## Task 9: Eval scores `security` in its own section

This lands **before** the check is switched on (Task 10), so the gate never sees a security finding, not even for one commit.

**Files:**
- Create: `test/eval-security.test.ts`
- Modify: `scripts/eval-score.ts`, `scripts/eval.ts`, `AGENTS.md` (one eval line), `fixtures/buggy-shop/next.config.ts` (the global document headers, Step 6), `docs/DECISIONS.md` (D288)

**Interfaces:**
- Consumes: `scoreRun`, `scorePerf`, `gatePerf`, `lintHeldOutPerf`, `PERF_CHECK`, `PerfScore`, the manifest lint (`scripts/eval-score.ts`).
- Produces (parameter and return types are those of the perf functions of the same shape):

```ts
export const SECURITY_CHECK = 'security';
/** Kept equal to SECURITY_RULES of @smokejumper/spec by a test: scripts import nothing from packages. */
export const SECURITY_RULE_IDS = ['secret-in-url', 'secret-in-page', 'mixed-content', 'cookie-flags', 'missing-headers', 'open-cors', 'server-disclosure'] as const;
export type SecurityScore = PerfScore;
export function scoreSecurity(run: Parameters<typeof scorePerf>[0], manifest: Parameters<typeof scorePerf>[1], mode: Parameters<typeof scorePerf>[2]): SecurityScore;
export function gateSecurity(score: SecurityScore): ReturnType<typeof gatePerf>;
export function lintHeldOutSecurity(manifest: Parameters<typeof lintHeldOutPerf>[0]): ReturnType<typeof lintHeldOutPerf>;
```

**Rules:** `scorePerf` and `scoreSecurity` differ only in the check id: extract one private `scoreAdvisory(check, …)` and have both call it. The gate filter (`scripts/eval-score.ts:156-158`) drops both ids. The manifest lint requires `match.rule` to be one of `SECURITY_RULE_IDS` on a `check: security` item, as it does for perf (lines 265-267). Never change an existing expectation of `test/eval-score.test.ts`.

- [ ] **Step 1: Write the failing tests** in `test/eval-security.test.ts`. Copy the `perfFinding`, `perfBug` and `perfTrap` helpers of `test/eval-score.test.ts` as `securityFinding(route, rule)`, `securityBug(id, route, rule)` and `securityTrap(id, route, rule)` with `check: 'security'` and `source: 'security'`; reuse that file's helper for an ordinary bug and finding.

```ts
it('SECURITY_RULE_IDS is the rule list of the spec package', () => {
  expect([...SECURITY_RULE_IDS]).toEqual([...SECURITY_RULES]);
});

it('the gate score sees neither a security finding nor a security item', () => {
  const manifest = [ordinaryBug, securityBug('bug-security-missing-headers', '/security/missing-headers', 'missing-headers')];
  const withSecurity = scoreRun({ findings: [ordinaryFinding, securityFinding('/', 'missing-headers')], pages }, manifest, 'crawl');
  const without = scoreRun({ findings: [ordinaryFinding], pages }, [ordinaryBug], 'crawl');
  expect(withSecurity).toEqual(without); // an unplanted security finding is not a gate false positive, a missed security bug is not a gate miss
});

it('scores security apart: a found bug, a missed bug, a false positive and a trap hit', () => {
  const manifest = [
    securityBug('bug-a', '/security/missing-headers', 'missing-headers'),
    securityBug('bug-b', '/security/open-cors', 'open-cors'),
    securityTrap('trap-a', '/security/ok', 'cookie-flags'),
  ];
  const findings = [
    securityFinding('/security/missing-headers', 'missing-headers'),
    securityFinding('/security/missing-headers', 'missing-headers'), // four headers are four findings of one planted bug
    securityFinding('/about', 'server-disclosure'),                 // planted nowhere
    securityFinding('/security/ok', 'cookie-flags'),                // the trap
    ordinaryFinding,                                                // not this section's
  ];
  const score = scoreSecurity({ findings, pages }, manifest, 'crawl');
  expect(score.applicable).toBe(2);
  expect(score.found.map((i) => i.id)).toEqual(['bug-a']);
  expect(score.recall).toBe(0.5);
  expect(score.falsePositives).toHaveLength(1);
  expect(score.trapHits.map((i) => i.id)).toEqual(['trap-a']);
  expect(gateSecurity(score).pass).toBe(false);
});

it('passes at recall 100 percent with no false positive and no trap hit, whether or not a finding gates', () => {
  const manifest = [securityBug('bug-a', '/security/open-cors', 'open-cors')];
  const score = scoreSecurity({ findings: [securityFinding('/security/open-cors', 'open-cors')], pages }, manifest, 'run');
  expect(gateSecurity(score)).toEqual({ pass: true, reasons: [] });
});

it('a perf finding is not scored in the security section, and the perf section is unchanged by security items', () => {
  const manifest = [perfBug, securityBug('bug-a', '/security/open-cors', 'open-cors')];
  expect(scoreSecurity({ findings: [perfFinding], pages }, manifest, 'crawl').falsePositives).toEqual([]);
  expect(scorePerf({ findings: [perfFinding, securityFinding('/x', 'open-cors')], pages }, manifest, 'crawl'))
    .toEqual(scorePerf({ findings: [perfFinding], pages }, [perfBug], 'crawl'));
});

it('the lint refuses a security item with no rule or an unknown rule, and any security item in the held-out manifest', () => {
  expect(lint([{ ...securityBug('bug-a', '/a', 'open-cors'), match: {} }])).toEqual([expect.stringContaining('bug-a')]);
  expect(lint([securityBug('bug-a', '/a', 'open-cor')])).toEqual([expect.stringContaining('open-cor')]);
  expect(lintHeldOutSecurity([securityBug('bug-a', '/a', 'open-cors')])).toEqual([expect.stringContaining('bug-a')]);
  expect(lintHeldOutSecurity([ordinaryBug])).toEqual([]);
});
```

`lint` stands for the manifest lint function of `scripts/eval-score.ts` (the one that holds the perf rule at lines 265-267). Take the exact field names of the score (`applicable`, `found`, `recall`, `falsePositives`, `trapHits`) from `PerfScore`; where a name differs, the perf tests at `test/eval-score.test.ts` (from the `perfFinding` helper down to line 600) are the model, and the assertions stay as strong as theirs.

- [ ] **Step 2: Run and see them fail.** `npx -y pnpm@12.23.0 vitest run --project unit test/eval-security.test.ts`. Expected: the imports fail.
- [ ] **Step 3: Write the code.** In `scripts/eval-score.ts`: the constants, `scoreAdvisory`, the three functions, the filter, the lint rule. In `scripts/eval.ts`: `ScoredRun.security`, filled in `scoreTarget` (lines 251-254); `printSecurityScores`, the twin of `printPerfScores` (lines 257-268), printing `security (advisory, scored apart): <mode> recall <n>% (<found>/<applicable>), <n> false positive(s)` and `GATE FAIL (security, <mode>): <reason>`; `lintHeldOutSecurity` beside the perf lint (line 392); `buggyShopPass = scoresPass && perfPass && securityPass && planned.ok` (line 409).
- [ ] **Step 4: Run and see them pass.** The new file, then `npx -y pnpm@12.23.0 vitest run --project unit test/eval-score.test.ts` (unchanged and green: the perf section did not move).
- [ ] **Step 5: Mutation proof.** Remove `SECURITY_CHECK` from the gate filter: the "gate score sees neither" test fails. Restore.
- [ ] **Step 6: The fixture sends document headers, before any check reads them.** Without this, `eval` is red from the commit that switches the check on (Task 10) until Task 11, because every buggy-shop route would be a security false positive. First record the numbers: `pgrep -fl chrome-headless-shell`, then `npx -y pnpm@12.23.0 eval`, and save the two score tables, the perf section, the pages count of each mode and the `findings per route` blocks of both fixtures to a scratch file outside the repo. Then add `headers()` to `fixtures/buggy-shop/next.config.ts` with the first row of the Task 11 table only (the three document headers on every page route except `/security/missing-headers`, `/api/*` and `/_next/*`), check them:

```bash
curl -sI http://localhost:3100/about
curl -sI http://localhost:3100/_next/static/does-not-exist.js
```

  (the three headers on the first, no `X-Content-Type-Options` on the second), run `npx -y pnpm@12.23.0 eval` again and compare: every number equal to the recorded ones except `wall`. A difference means a header changed a page's behaviour: narrow the source, never accept the difference.

  This step rests on one thing this plan did not try: that a Next.js `headers()` source with a negative lookahead (`/((?!api/|_next/|security/missing-headers).*)`) matches every page route, `/` included, and leaves the static assets out. If it does not, list the page routes in the source another way; if no form works, stop and report.

- [ ] **Step 7: Docs and decision.** `AGENTS.md`, under the `perf` eval line: "`eval` scores `security` in its own section, on `fixtures/buggy-shop` only: recall 100 percent and 0 false positives against the `check: security` items of its manifest; a security finding never gates." **D288**: the section, the filter, why held-out gets none, the fixture-wide headers that make 0 false positives possible, and the three `https`-only cases that the `http` fixture cannot plant.
- [ ] **Step 8: Commit** (two commits).

```bash
git add scripts/eval-score.ts scripts/eval.ts test/eval-security.test.ts AGENTS.md docs/DECISIONS.md
git commit -m "feat(eval): score the security check in its own section"
git add fixtures/buggy-shop/next.config.ts
git commit -m "test(fixtures): buggy-shop sends the document security headers"
```

---

## Task 10: Switch the check on

**Security review after this task** (the never-print test and the wiring it proves).

**Files:**
- Create: `packages/cli/test/security.browser.test.ts`, `packages/report/test/security.test.ts`, `test/static-server.test.ts` if no test of the helper exists
- Modify: `packages/checks/src/index.ts` (`defaultChecks`), `packages/checks/test/index.test.ts`, `packages/cli/src/commands/shared.ts` (lines 312-360), `packages/cli/src/commands/run.ts`, `crawl.ts`, `baseline.ts` (the `--dev-server` help text), `scripts/skill-commands.ts` if it quotes that text, `skills/smokejumper/references/commands.md` (generated), `test/helpers/static-server.ts`, every existing test the triage of Step 6 names, `docs/DECISIONS.md` (D289)

**Interfaces:**
- Consumes: `security` (Tasks 7 and 8); `ResolvedConfig.checks.security` (Task 2); `RunPlan.security` (Task 4).
- Produces:

```ts
// test/helpers/static-server.ts
export const DOCUMENT_HEADERS = { 'content-security-policy': "frame-ancestors 'self'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' } as const;
// ServerOptions.documentHeaders?: boolean  (default true): set DOCUMENT_HEADERS on the response to a request whose
// sec-fetch-dest is "document", before the route handler runs, so a handler may still replace or remove one

// packages/cli/src/commands/shared.ts, where the plan is built
// plan.security = { rules: config.checks.security.rules }
// checks: config.checks.security.enabled ? defaultChecks : defaultChecks.filter((c) => c.id !== 'security')
```

New `--dev-server` help text, the same in `run`, `crawl` and `baseline`: `the target is a dev server: duplicate requests do not gate, the perf audits that measure the build are skipped, and the security check does not ask for a CSP or HSTS`.

- [ ] **Step 1: Write the failing tests.**

`packages/checks/test/index.test.ts`: the sorted ids gain `security` (nine); the listener list is unchanged (`console`, `duplicate-requests`, `failed-requests`).

`packages/cli/test/security.browser.test.ts`, modelled on `packages/cli/test/perf.browser.test.ts` (`runCli(args, { cwd })`, `tempProject(files)`, `latestRun(cwd)` of `packages/cli/test/helpers.ts`, and its config and spec builders). Each test starts its own server on port 0 with `documentHeaders: false` where it wants the header rule to fire. The marker test:

```ts
// One marker per channel, so a leak names its channel. Each is built at run time; the tail is what must never appear.
const MARK = {
  html: 'AK' + 'IA' + 'SJMARKERHTML0001',
  script: 'AK' + 'IA' + 'SJMARKERSCRP0001',   // inside an inline <script> as a string literal
  console: ['AK', 'IA', 'SJMARKERCONS0001'],  // joined in the page and logged with console.error
  urlJwt: ['eyJ' + 'sjmarkerurlhead', 'eyJ' + 'sjmarkerurlbody', 'sjmarkerurlsign'].join('.'), // ?data=<jwt> to the second server
  urlParam: 'sjmarkerparam' + '0123456789',   // ?api_key=<value> to the second server
  cookie: 'sjmarkercookie' + '0123456789',    // Set-Cookie: sid=<value>
  header: 'sjmarkerheader' + '0123456789',    // X-Powered-By: <value>
};
const TAILS = ['SJMARKERHTML0001', 'SJMARKERSCRP0001', 'SJMARKERCONS0001', 'sjmarkerurl', 'sjmarkerparam', 'sjmarkercookie', 'sjmarkerheader'];

it('no output of a run holds any part of a planted secret beyond its first 4 characters', async () => {
  const r = await runCli(['run'], { cwd });   // cwd: a tempProject with a config (baseURL: site.url) and one spec for the page
  const { dir: run, report } = await latestRun(cwd);

  // positive control: the secrets were seen, by this check and by the console check
  const rules = report.findings.filter((f) => f.source === 'security').map((f) => `${f.details.ruleId} ${f.target}`).sort();
  expect(rules).toEqual([
    `cookie-flags sid`,
    `missing-headers content-security-policy`, `missing-headers frame-protection`, `missing-headers referrer-policy`, `missing-headers x-content-type-options`,
    `secret-in-page aws-access-key-id`,
    `secret-in-url ${otherHost} api_key`, `secret-in-url ${otherHost} data`,
    `server-disclosure x-powered-by`,
  ]);
  expect(report.findings.find((f) => f.source === 'security' && f.target === 'aws-access-key-id').message).toBe('secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED');
  expect(report.findings.some((f) => f.source === 'console' && f.message.includes('AKIA…REDACTED'))).toBe(true); // another check quoted it, masked

  const outputs: Record<string, string> = {
    stdout: r.stdout,
    stderr: r.stderr,
    'report.json': await readFile(join(run, 'report.json'), 'utf8'),
    'report.html': await readFile(join(run, 'report.html'), 'utf8'),
    'summary.md': await readFile(join(run, 'summary.md'), 'utf8'),
    'junit.xml': await readFile(join(run, 'junit.xml'), 'utf8'),
  };
  for (const name of await readdir(join(run, 'requests'))) outputs[`requests/${name}`] = await readFile(join(run, 'requests', name), 'utf8');
  for (const [name, text] of Object.entries(outputs)) for (const tail of TAILS) {
    expect(text, `${tail} in ${name}`).not.toContain(tail);
  }
});
```

The positive control on the `console` finding assumes that check quotes the text of a `console.error` in its message; if it does not, find the field that holds the text and assert the masked form there. Run the crawl once more with `--verbose` in the same test file and make the same sweep over stdout and stderr (the debug lines go through `redactText` too). If a run writes other text files (list the run directory in the test and fail on a text file the sweep does not read), add them to `outputs`.

The other CLI tests of the file:

```ts
it('a run whose only findings are security findings exits 0, and JUnit has no failure', async () => {
  const r = await runCli([...]);            // one page, no document headers, nothing else wrong
  expect(r.code).toBe(0);
  expect(report.findings.length).toBeGreaterThan(0);
  expect(report.findings.every((f) => f.source === 'security' && f.gating === false)).toBe(true);
  expect(junit).not.toContain('<failure');
});

it('checks.security.enabled: false runs without the check', async () => {
  // config: checks: { security: { enabled: false } }; the same page as above
  expect(report.findings.filter((f) => f.source === 'security')).toEqual([]);
});

it('checks.security.rules switches one rule off and leaves the others', async () => {
  // config: checks: { security: { rules: { 'missing-headers': false } } }; a page with no headers and X-Powered-By
  expect(report.findings.filter((f) => f.source === 'security').map((f) => f.details.ruleId)).toEqual(['server-disclosure']);
});

it('an unknown rule in the config is exit 2 and lists the accepted rules', async () => {
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('unknown config key "checks.security.rules.missing-header"; accepted keys: secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure');
});

it('--dev-server does not ask for a CSP', async () => {
  expect(targets).toEqual(['frame-protection', 'referrer-policy', 'x-content-type-options']);
});

it('two runs give the same fingerprints, and a two-page crawl groups a missing header as one fix', async () => {
  const first = await fingerprintsOf(await crawlTwoPages());
  const second = await fingerprintsOf(await crawlTwoPages());
  expect(second).toEqual(first);
  const referrer = report.findings.filter((f) => f.target === 'referrer-policy');
  expect(referrer.map((f) => f.route).sort()).toEqual(['/', '/b']);
  expect(new Set(referrer.map((f) => f.groupKey)).size).toBe(1);
  expect(new Set(referrer.map((f) => f.fingerprint)).size).toBe(2);
});

it('baseline records a security finding and a later run shows it as baseline, not new', async () => {
  const before = await runOnePage();                                     // no baseline file yet; a page with no document headers
  expect(before.findings.filter((f) => f.source === 'security').map((f) => f.status)).toEqual(['new', 'new', 'new', 'new']);
  expect((await runCli(['baseline'], { cwd })).code).toBe(0);
  const after = await runOnePage();
  expect(after.findings.filter((f) => f.source === 'security').map((f) => f.status)).toEqual(['baseline', 'baseline', 'baseline', 'baseline']);
});
```

In these sketches `runCli([...])` is `runCli(['run'], { cwd })` (with `--dev-server` where the test says so), and `runOnePage`, `crawlTwoPages`, `fingerprintsOf`, `report`, `junit` and `targets` are local helpers of the test file: each runs the CLI in a `tempProject` whose config (`baseURL: site.url`, and the `checks` key under test) and specs the test writes, as `packages/cli/test/perf.browser.test.ts:50` and `packages/cli/test/baseline.browser.test.ts:34-46` do, and reads `latestRun(cwd).report` or the run directory's `junit.xml`. `crawlTwoPages` is a `run` over two specs, routes `/` and `/b`. The finding statuses are those of the report schema (`new`, `baseline`, `suppressed`; `packages/core/src/report-schema.ts:43`).

`packages/report/test/security.test.ts`, with `finding`, `report` and `tab` of `packages/report/test/helpers.ts`:

```ts
const sec = (route: string, over: Partial<Finding> = {}): Finding =>
  finding({ source: 'security', severity: 'low', gating: false, route, target: 'referrer-policy', groupKey: 'g-referrer', id: `f${route}`, fingerprint: `fp${route}`,
    message: 'missing-headers: the document response has no Referrer-Policy', details: { ruleId: 'missing-headers', subject: 'referrer-policy', devServer: false }, ...over });

it('lists security in the check filter of the Findings tab and shows two routes as one row', () => {
  const html = renderHtml(report([sec('/a'), sec('/b')]));
  const findings = tab(html, 'findings');
  // the filter control and the row markup are those grouping.test.ts asserts for a perf pair: same assertions, check "security"
  expect(findings).toContain('missing-headers: the document response has no Referrer-Policy');
  expect(findings.split('missing-headers: the document response has no Referrer-Policy').length - 1).toBe(1); // one row for two routes
});

it('counts security findings in the advisory line of the Overview', () => {
  const html = renderHtml(report([sec('/a'), sec('/b'), sec('/a', { target: 'x-content-type-options', groupKey: 'g-nosniff', id: 'f3', fingerprint: 'fp3' })]));
  expect(tab(html, 'overview')).toContain('<b>2 borderline</b> results are advisory and do not fail the run.');
});

it('adds no tab', () => {
  const ids = (html: string): string[] => [...html.matchAll(/role="tab"[^>]*aria-controls="([^"]+)"/g)].map((m) => m[1] as string);
  expect(ids(renderHtml(report([sec('/a')])))).toEqual(ids(renderHtml(report([finding()]))));
});

// summary.md, the PR comment (both are renderMarkdown) and junit.xml treat it like any other advisory finding:
// the same pair with source "perf" renders the same text, check name apart
it.each([
  ['renderMarkdown', (r: Report) => renderMarkdown(r)],
  ['renderJunit', (r: Report) => renderJunit(r)],
])('%s renders a security finding as it renders a perf advisory finding', (_name, render) => {
  const asSecurity = render(report([sec('/a'), sec('/b')]));
  const asPerf = render(report([sec('/a', { source: 'perf' }), sec('/b', { source: 'perf' })]));
  expect(asSecurity.replaceAll('security', 'perf')).toBe(asPerf);
  expect(asSecurity).not.toBe(asPerf); // positive control: the check name is shown somewhere, or the two would be equal
});
```

If `renderJunit` shows no advisory finding at all, its positive control fails: then assert instead that both outputs are equal and hold no `<failure`, and say in the test name that JUnit lists gating findings only.

Take the selector for the tab list and the exact filter markup from the existing report tests (`packages/report/test/grouping.test.ts`); the three behaviours asserted stay as written. These report tests may pass at once, since the renderer builds its filter from the findings: for each one that does, give a mutation proof (drop non-gating groups from `borderlineLine` in `packages/report/src/html/tab-overview.ts:70`, see the count test fail, restore).

- [ ] **Step 2: Run and see them fail.** `pgrep -fl chrome-headless-shell` first. `npx -y pnpm@12.23.0 vitest run --project browser packages/cli/test/security.browser.test.ts`. Expected: no `security` finding in any report (the check is not in `defaultChecks`), and the config keys are not read.
- [ ] **Step 3: Write the code.** `defaultChecks` gains `security`, last. `shared.ts`: `plan.security` and the `enabled` filter. The help text in the three commands; then `npx -y pnpm@12.23.0 gen:skill-commands`.
- [ ] **Step 4: Run and see them pass.** The CLI file, the report file, `packages/checks/test/index.test.ts`.
- [ ] **Step 5: The test server sends document headers.** Write the test first (a navigation to a server page has the three headers; a fetch of a script from it does not; a server started with `documentHeaders: false` sends none; a handler that sets its own `content-security-policy` wins), see it fail, then add `DOCUMENT_HEADERS` and the option to `test/helpers/static-server.ts`. In the same commit, `packages/checks/test/security.browser.test.ts` passes `documentHeaders: false` to `createEnv` and to its second server, and `packages/cli/test/security.browser.test.ts` does the same for each server whose page must lack the headers: those files set every header by hand, and a default would hide the bare pages. Run both files again and see them green.
- [ ] **Step 6: Run the whole suite and sort every failure.** `npx -y pnpm@12.23.0 test`. For each failing test that existed before this plan, exactly one of three answers, written in the commit body:
  1. **The page is not realistic.** Its server is not the shared helper, or the page sets a cookie named like a session without flags by accident: make the page or its server send what a real site sends.
  2. **The test lists every finding or every check on purpose** (a golden report, a count of checks, a summary line): extend the expectation with the security rows, each one read and understood.
  3. **The check is wrong** (it fires where the spec says it must not): fix the check and add the case to Task 5, 6, 7 or 8.

  Never delete an assertion, never loosen an exact list to `toContain`, never switch the check off in a test to make it pass (a test about another check may pass `checks:` explicitly, as the checks tests already do).
- [ ] **Step 7: Decision.** **D289**: the test servers send document headers by default and why; the count of tests that took each of the three answers; the `https` stand-in (`frontHttps`) and what it does not prove (no TLS, no real secure-context behaviour beyond what Chromium grants a fulfilled `https://localhost`).
- [ ] **Step 8: Commit** (two commits: the helper, then the switch).

```bash
git add test/helpers/static-server.ts test/static-server.test.ts packages/checks/test/security.browser.test.ts
git commit -m "test: loopback test servers send the document security headers"
git add packages/checks/src/index.ts packages/checks/test/index.test.ts packages/cli/src/commands/shared.ts packages/cli/src/commands/run.ts packages/cli/src/commands/crawl.ts packages/cli/src/commands/baseline.ts scripts/skill-commands.ts skills/smokejumper/references/commands.md packages/cli/test/security.browser.test.ts packages/report/test/security.test.ts docs/DECISIONS.md
git commit -m "feat(cli): run the security check by default, with config switches"
```

Add to the second `git add` every existing test file the triage changed, by name.

---

## Task 11: Planted bugs and traps in `fixtures/buggy-shop`

**Files:**
- Create: `fixtures/buggy-shop/app/security/page.tsx` and one `page.tsx` under each of `missing-headers`, `server-disclosure`, `cookie-flags`, `open-cors`, `secret-in-page`, `secret-in-url`, `ok`; `fixtures/buggy-shop/smokejumper/specs/security-index.md` and one `security-<name>.md` per page (eight specs; `packages/cli/test/changed.browser.test.ts:227` counts the spec files against the routes)
- Modify: `fixtures/buggy-shop/next.config.ts`, `fixtures/buggy-shop/app/about/page.tsx` (one link, beside `Perf lab`), `fixtures/buggy-shop/manifest.json`

**Interfaces:**
- Consumes: the check as shipped; the eval section of Task 9.
- Produces: twelve manifest items, shaped like the perf ones:

```json
{ "id": "bug-security-missing-headers", "route": "/security/missing-headers", "check": "security", "expected": "finding", "modes": ["crawl", "run"], "match": { "rule": "missing-headers" } }
```

Bugs (six): `bug-security-missing-headers`, `bug-security-server-disclosure`, `bug-security-cookie-flags`, `bug-security-open-cors`, `bug-security-secret-in-page`, `bug-security-secret-in-url`, each on its own route. Traps (six, all on `/security/ok`, `"expected": "no-finding"`): `trap-security-missing-headers`, `trap-security-server-disclosure`, `trap-security-cookie-flags`, `trap-security-open-cors`, `trap-security-secret-in-page`, `trap-security-secret-in-url`. No `mixed-content` item: the fixture is `http`.

**Rules:**
- Never weaken a planted expectation. If a planted page is not found, fix the check or the page.
- No secret-shaped literal in a page source. Build at render time: `['AK', 'IA', 'FIXTUREKEY000001'].join('')`.
- Every planted page is clean for the eight other checks: copy the structure of `fixtures/buggy-shop/app/perf/ok/page.tsx` (one `h1`, labelled content, no client fetch, images with sizes).
- The index page links with `prefetch={false}`, as `/perf` does.

`next.config.ts` `headers()`:

| Source | Headers |
| --- | --- |
| every page route except `/security/missing-headers`, and not `/api/*` or `/_next/*` (`/((?!api/|_next/|security/missing-headers).*)`) | `Content-Security-Policy: frame-ancestors 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` |
| `/security/server-disclosure` | `X-Powered-By: buggy-shop` |
| `/security/cookie-flags` | `Set-Cookie: sid=fixture; Path=/security/cookie-flags` |
| `/security/open-cors` | `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Credentials: true` |
| `/security/ok` | `Server: buggy-shop` (no version), `Access-Control-Allow-Origin: *` (no credentials), `Set-Cookie: theme=dark; Path=/security/ok` (not a session name) |

`/security/ok` also renders: a publishable-key-shaped string and a test-mode-key-shaped string built at render time; an AWS-shaped string inside `<pre data-smokejumper-ignore>`; an image from its own origin with `?token=` and a 20-character built value. `/security/secret-in-url` is a server component that reads the `host` request header, swaps `localhost` for `127.0.0.1` (or back), and renders an image from that other name of the same server with `?api_key=` and a 20-character built value that is not a secret shape.

- [ ] **Step 1: Take the numbers before.** They were recorded in Task 9 Step 6; run `npx -y pnpm@12.23.0 eval` once (`pgrep -fl chrome-headless-shell` first) and confirm they still hold with the check on, and that the security section reads 0 of 0 with 0 false positives. Note the crawl's page count against `crawl.maxPages` (default 50): eight more pages must fit, or the fixture config raises `crawl.maxPages` in this task.
- [ ] **Step 2: Add the manifest items first** and run `npx -y pnpm@12.23.0 eval`. Expected: `GATE FAIL (security, crawl)` and `(security, run)`: recall 0 of 6 (the planted routes do not exist yet). This is the failing test of this task.
- [ ] **Step 3: Add the per-route headers, the pages, the specs and the link.** Then check the headers by hand against a built fixture, one command each:

```bash
curl -sI http://localhost:3100/security/missing-headers
curl -sI http://localhost:3100/security/ok
curl -sI http://localhost:3100/security/cookie-flags
```

  Expected: none of the three document headers on the first; the three plus `Server: buggy-shop`, `Access-Control-Allow-Origin: *` and the `theme` cookie on the second; the `sid` cookie on the third. Also view the source of `/security/ok` once and confirm what the design says: the marked example appears a second time inside an inline script. That copy is what the exemption rule is for; the trap must hold because of the rule, not because the copy is absent.

  This task rests on one thing this plan did not try: that `Set-Cookie` and `Server` can be set from a Next.js `headers()` entry. If a header does not arrive, set it another way that keeps the route a plain page (a `middleware.ts` matcher, or a route handler for that one page) and say so in the commit; if no way works, stop and report.

- [ ] **Step 4: Run eval and compare.** `npx -y pnpm@12.23.0 eval`. Required:
  - `security (advisory, scored apart): crawl recall 100% (6/6), 0 false positive(s)` and the same for `run`.
  - The two gate tables and the perf section of buggy-shop, and everything of held-out-vite, are the same as recorded in Task 9 except the `pages` and `wall` columns. Any other difference is a finding of another check on a new page (fix the page) or a header changing an old page's behaviour (narrow the header source); it is never accepted.
  - `plan --no-model --all` still validates, and 0 model calls.
- [ ] **Step 5: Run the fixture's other tests.** `npx -y pnpm@12.23.0 test`. A test that counts the fixture's routes, specs or findings is updated with the new exact number.
- [ ] **Step 6: Commit.**

```bash
git add fixtures/buggy-shop/next.config.ts fixtures/buggy-shop/app/security fixtures/buggy-shop/app/about/page.tsx fixtures/buggy-shop/manifest.json fixtures/buggy-shop/smokejumper/specs
git commit -m "test(fixtures): plant security bugs and traps in buggy-shop"
```

Stage the eight spec files by name if the specs directory holds unrelated changes.

---

## Task 12: Docs, skill text, P19, changeset

**Files:**
- Modify: `docs/checks.md`, `docs/architecture.md` (lines 37 and 65), `docs/releasing.md` (where it counts the checks), `docs/quickstart.md` (lines 3 and 9), `README.md` (line 3), `skills/smokejumper/SKILL.md`, `skills/smokejumper/references/qa-change.md` (line 40), `skills/smokejumper/references/checklist.md` (line 3), `docs/decisions-pending.md`
- Create: `.changeset/v0-2-security-check.md`

**Interfaces:**
- Consumes: the behaviour as shipped by Tasks 1 to 11, and the wording of D280 to D289. Where a doc and the code disagree, the code and its tests win and the doc is corrected.
- Produces: no code. `test/docs.test.ts` is the test of this task: every `smokejumper <command> --flag` written in these files must exist.

- [ ] **Step 1: `docs/checks.md`.** Line 3 becomes "Nine code checks… Eight of them produce findings" (read the sentence; keep its claim true). A row in the severity table (lines 20-29): `security`, `info` to `high`, never gating. A line in "One row per fix" (line 46) that a missing header on every route is one row. A `## security` section after `## perf` (line 161) with: what it reads and that it is passive; the rules table (id, fires when, severity, must not fire when) taken from the spec and corrected to what was built (`open-cors` has one clause; the `Referrer-Policy` meta; the token-like value test); the target and subject of each rule; the message format and the never-print rule (`AWS access key id AKIA…REDACTED`); how to suppress (spec `checks.security.ignore`) and how to switch off (config `checks.security`); `--dev-server`. Under "Known limitations" (line 211): page passes only (a sign-in flow's cookies are not seen); `https`-only rules; a public-by-design key fires `secret-in-page`; the DOM is scanned, not the served bytes; screenshots and traces are not masked; a reflected CORS origin is not detected; a cookie's baseline entry covers a later lost flag.
- [ ] **Step 2: The other docs.** `architecture.md` and `releasing.md`: "eight" becomes "nine" where it counts checks. `quickstart.md` and `README.md`: name `security` where the checks are listed, by editing the existing line. Then `wc -l README.md`: at most 120. `docs/specs.md`, `docs/config.md` and `docs/report-schema.md` were done in Tasks 1, 2 and 4: read them once more against the shipped behaviour.
- [ ] **Step 3: Skill text.** `qa-change.md:40`: `security` among the `source` values, with one sentence that its findings are advisory and are reported to the user, not fixed blindly. `SKILL.md` and `checklist.md`: where the checks or the advisory findings are listed, add it. `skills/smokejumper/references/commands.md` is generated and was regenerated in Task 10; run `npx -y pnpm@12.23.0 gen:skill-commands` again and expect no diff.
- [ ] **Step 4: P19.** A row after P18 in `docs/decisions-pending.md`: "**P19. May a `security` rule gate?** Options: (a) stay advisory; (b) `secret-in-page` and `secret-in-url` gate; (c) a config switch per rule (`checks.security.gate`). Default taken: (a), every rule advisory in 0.2.0. What would change it: false-positive rates from real sites for the two `high` rules."
- [ ] **Step 5: Changeset.** `.changeset/v0-2-security-check.md`, in the form of `.changeset/v0-2-perf-capture.md`:

```md
---
'smokejumper': minor
---

- New `security` check: seven passive, advisory rules (`secret-in-url`, `secret-in-page`, `mixed-content`, `cookie-flags`, `missing-headers`, `open-cors`, `server-disclosure`). It never gates.
- Secret shapes (private key blocks, AWS, GitHub, Stripe live, Slack, Google keys, JWTs) are masked in every output of a run, by every check.
- Config `checks.security` switches the check or single rules off; a spec's `checks.security.ignore` suppresses by rule and subject.
- `report.json`: `findings[].source` gains `security`; `schemaVersion` stays 1.
```

- [ ] **Step 6: Run the guardrails.** `npx -y pnpm@12.23.0 vitest run --project unit test/docs.test.ts` and `npx -y pnpm@12.23.0 vitest run --project unit test/boundaries.test.ts`.
- [ ] **Step 7: Commit.**

```bash
git add docs/checks.md docs/architecture.md docs/releasing.md docs/quickstart.md README.md skills/smokejumper/SKILL.md skills/smokejumper/references/qa-change.md skills/smokejumper/references/checklist.md docs/decisions-pending.md .changeset/v0-2-security-check.md
git commit -m "docs: the security check, its rules, limits and the P19 question"
```

---

## Phase gate

Run in this order, one at a time, `pgrep -fl chrome-headless-shell` before each browser-heavy one:

1. `npx -y pnpm@12.23.0 typecheck`
2. `npx -y pnpm@12.23.0 test`
3. `npx -y pnpm@12.23.0 vitest run --sequence.shuffle`
4. `npx -y pnpm@12.23.0 build`
5. `npx -y pnpm@12.23.0 eval`: both fixtures pass, the security section reads 6 of 6 and 0 false positives in both modes, 0 model calls.
6. `npx -y pnpm@12.23.0 mutate`: survivors in `secret-shapes.ts`, `security-audits.ts` and `security-content.ts` triaged and listed in the report.

Then the reviewer, with the security lens named, over the whole diff. The report to the lead names: each of D280 to D289 and its task, the count of existing tests changed in Task 10 by answer, the before and after eval tables, the survivors, and the open points below.

## Open points for the lead

1. **`open-cors`, second clause.** Not built (D285). Overrule before Task 5 if a probing request is acceptable after all.
2. **The `https` browser tests** rest on route fulfilment (Task 8). If Chromium does not cooperate, the choice is unit rows only, or a test certificate in the repo (rejected here: a private key in the tree).
3. **`secret-in-url` and the name list.** The spec's rule fires on `keyword=` and `postcode=`; the plan adds a token-like value test and exempts `code` and `state` by exact name (D286).
4. **Masking in `redactText`** changes text that other checks print (a JWT in a console error is now masked). That is wider than the spec's "a security finding never prints a secret", and it is what makes the marker test pass for the whole report.

## Self-review

- **Spec coverage.** Seven rules: Tasks 5 to 8, each with a `trigger-` and a `clean-` page. Never-print: Tasks 3, 7, 8, 10. Config and spec validation: Tasks 1, 2, 10. Report schema and migration note: Task 4. `report.html`, JUnit, summary: Task 10. Eval section: Tasks 9, 11. Docs, skill, README, quickstart: Tasks 1, 2, 4, 12. D280 to D289: Tasks 4, 1, 2, 3, 5, 5, 6, 7, 9, 10. P19 and the changeset: Task 12.
- **Not built, and said so:** the reflected-origin clause of `open-cors`; planted `https`-only cases.
- **Literal check.** The plan was searched for the seven shapes with their own patterns: no match. Every trigger is an expression.
- **Nothing was run.** No test, eval, build or browser. The one measurement is a read of the built fixture's HTML (the repeated text in an inline script).
- **Types across tasks.** `SecurityRuleId` and `SecurityRuleSwitches` (Task 1) are used by Tasks 2, 4, 7, 10. `SecretKind`, `findSecrets`, `maskSecrets`, `isSensitiveQueryName` (Task 3) by Tasks 4 and 6. `SecurityIssue` (Task 5) by Tasks 6, 7, 8. `SecurityContext` (Task 4) by Tasks 7 and 10. `RunOptions.security` (Task 7) and `RunOptions.https` (Task 8) are test-helper fields only.
- **Proportion.** Twelve tasks; the two largest (7 and 8) are split by rule family, and the suite-wide triage has its own step.
