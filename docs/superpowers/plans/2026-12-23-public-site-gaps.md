# Public-site gaps before 0.5.0: implementation plan

**Goal:** remove the five causes that cost the most in the second public-site round, and measure 0.4.0 and the new build on the same sites.

**Why:** 0.5.0 scored 53.2 of 100 on five new sites (0.4.0: 55.3 on five others). The owner approved on 2026-12-23: hold the merge, fix the five gaps, rescore both versions on nine sites, then score five fresh ones.

**Expected effect (projection with the script of round two, not a measurement):** the five fixes alone lead to 56 to 59. Fixing the grouping lowers the number, because nine true rows become one. The small additions below come from both reviewers' lists and sit in the same files.

## Global constraints

- `AGENTS.md` and `.agents/skills/test-quality/SKILL.md` hold. A failing test first. Never weaken a planted expectation. No network in unit tests; loopback fixtures only. No name of a real site or company in code, tests or docs.
- No new dependency. `schemaVersion` stays 1. A fingerprint of an existing finding never changes.
- smokejumper never hides that it is an automated browser: no changed user agent, no retry under another identity, no way around a refusal.
- A run that could not check pages is never a pass.
- `docs/DECISIONS.md`, `README.md`, `packages/cli/CHANGELOG.md`, `docs/report-schema.md` and `docs/cli.md` belong to the lead. Each writer puts the text it proposes for them in its report.

## Task A: refusals, `#/` pages, page budget (`packages/core`, crawl and page pass)

**A1. The site refuses the crawler (D451).** In a crawl, a document that answers 403 or 429 to a page pass without a sign-in and without `http` access is a refusal: the link probe had answered under 400 before.
- No check runs on the refusal body, and it gives no finding, link, picture finding or metric. The page is kept with its status and `incomplete: ['refused']` (a new crawl mark beside `links`; export the constant from `pass-warnings.ts`; `isCheckId` is false for it). Exit 3 when nothing else gates.
- After 3 refused page loads the crawl loads no further page and probes no further link. Pages not loaded for that reason are counted in the warning.
- One warning for the run, not one per page: `the site refused N of M page checks (403), which looks like protection against automated visits; those pages were not checked`. `incomplete.ts` of the CLI gives the same reason.
- When a run has a refusal, `broken-links` findings with status 403 or 429 are not gating and say why.
- Unchanged: a signed-in crawl (D420), a spec run, a start URL that answers 403 to its probe (an error).

**A2. Pages behind `#/` (D452).** A link whose hash starts with `#/` or `#!/` is a page of its own. Any other hash is dropped as today.
- The route is the path plus the hash without its query (`/#/product/1`). The key of its files differs for each such address. The route, key and fingerprint of every page without such a hash stay as they are.
- The HTTP probe asks the address without the hash. The safety list, `exclude` and the login paths are applied to the hash path too (`#/logout` is never opened with credentials).
- A spec for `/` does not claim `/#/x`. `broken-links` and the `/x` and `/x/` comparison do not treat hash pages as documents of their own.
- `plan` does not draft for such pages yet and says how many it left out.

**A3. The page budget goes to different pages (D453, amends D439).**
- `/x`, `/x/`, `/x.html` and `/x/index.html` are one page when their answers match as in D439.
- Of links that differ only in the value of `hl`, `lang`, `locale` or `language`, where the value is a language code, only the first is visited, or none when the address without it is visited. One warning counts them.

## Task B: refusals by other sites, expected 401, secret wording (`packages/checks`, `packages/report`)

**B1. Another site refuses an automated browser (D454).** Advisory with the reason, no longer gating:
- a cross-origin script or stylesheet that ends in 403, 429, `ERR_HTTP2_PROTOCOL_ERROR`, `ERR_CONNECTION_RESET` or `ERR_EMPTY_RESPONSE`. 404, 410, 5xx, DNS and refused connections still gate;
- a `console.error` whose location is the document of a frame of another origin;
- the browser's message that a frame was refused, only when a document of that origin answered 403 or 429 in the same pass. Without that proof it still gates: a frame that forbids embedding is a real fault.
- An origin of `apiOrigins` is the app's own and gates as before.

**B2. A 401 to an anonymous visitor (D455).** A same-origin `GET` by `fetch` or `xhr` that answers 401 is advisory when the pass has no sign-in and no `http` access. With either it gates as before. 403 is unchanged.

**B3. Secret wording (D456).** `session` alone in the address of a request to another origin is not a credential. A Google browser key found in a page is not titled as a leaked secret on the Overview: it says to check that the key is restricted. Every other secret keeps its rule, severity and card.

## Task C: one cause, one row (`packages/checks` overflow and duplicate requests, `packages/core` grouping)

**C1. Overflow (D457).** Page-scroll findings of the same tag, left edge, right edge and viewport width share a `groupKey`, whatever their classes and route. The key of before is kept in `details.oldGroupKey`, as in D433, so `ignore` entries still match. Fingerprints and targets do not change. `overflow.ts` records the left edge in `details.leftEdge`.

**C2. Redirect loops (D458).** `duplicate-requests` does not count the hops of one redirect chain as repeated requests.

## Task D: addresses in journeys (`packages/ai`, plan pack and ingest in `packages/cli`)

**D1 (D459).** `URL contains /x` also holds for `/x.html` and `/x/index.html`, never for `/x.htmlfoo` or `/x-error.html`. A pattern with a `#part` is compared with the hash as well; a pattern without one ignores it. The failure message shows the whole address, hash included, redacted as other addresses are.
**D2.** The plan pack says in one sentence how an address is compared.
**D3.** The request log of a journey can be cited in `analyze --ingest`, and the review pack names the picture of the page a journey ended on.

## Review focus

1. A real outage behind 403 (the app's own API or asset host) must still gate.
2. An app whose own pages answer 403 to everybody: the crawl is incomplete, never a pass.
3. A hash page that needs a sign-in, or a `#/logout` link on a signed-in page.
4. Two different faults with the same tag and edges.
5. A baseline or `ignore` entry written by 0.4.0 or an earlier 0.5.0 build.

## Order

1. A, B, C and D in four worktrees at once; each writer runs typecheck and unit tests only. The lead owns every browser run.
2. The lead merges one at a time, runs unit, browser and eval gates, and writes the decisions and docs.
3. Two reviewers read the integrated diff, one of them for safety and sign-in handling. Fixes, then the gates again.
4. Measurement, by the protocol in `.scratch/validation/round3/PROTOCOL.md`, fixed before the first run.
5. README, changelog, site and pull request with the numbers as they come out (D450).
