# Checks

Ten code checks run on every page at every viewport, with no model. Nine of them produce findings; `vitals` records metrics only. Which findings fail a run is decided by these checks alone, and `perf`, `security` and `layout` are advisory: no `security` or `layout` finding fails a run, and no `perf` audit does, except `slow-load` and a finished `slow-request` to the app's own origin or an `apiOrigins` origin over the fail limit (10 s by default, `perf.slowFailMs`), which fail the run unless `--dev-server` is set; a slow page load counts only when a second load is over the limit too ([perf](#perf)).

## How a page is checked

A page pass loads one page (a spec's URL in `run`, a discovered URL in `crawl`) at one viewport width:

1. A fresh browser context opens with the viewport (the width and height of the screen of that width, see [`viewports`](config.md#viewports); below 768 px a phone: mobile viewport, touch), the spec's sign-in state when it names one, and tracing on.
2. Every check sets up its listeners, then the page loads (the `load` event, 30 s timeout). A navigation that fails is tried once more on a fresh page. If it fails again, the pass reports a gating `page` finding, `Page did not load: <error>` (see [Page findings](#page-findings)), together with what the listener checks saw.
3. The pass waits for the network to go idle, for at most 10 s (a timeout is a warning, not a failure), then 500 ms more.
4. If the page landed on another origin, or on a login path it did not ask for, the pass reports a gating `page` finding and runs no check on the page it landed on (below).
5. Each check measures the page. `overflow` and `layout` measure twice, 1 s apart, and keeps only what it found both times, so a transient state (an animation, a late font) is not reported.
6. Evidence is saved in the run directory: a screenshot of the viewport, a picture of the whole page and, at the narrowest and widest width, its first slices ([`capture.fullPage`](config.md#capture)), a picture of the element for each finding that names one, in its surroundings and with a box round it (a sideways scroll also has a dashed line at the right edge of the screen; at most 20 per pass, layout findings first, none for suppressed findings), the request log, and a Playwright trace when the pass has at least one finding that is not suppressed. See [cli.md](cli.md#the-run-directory).

A check that throws becomes a warning in the report; it never stops the pass. The check is also listed in `pages[].incomplete` for that page, so the run exits 3 (never 0) when nothing gates, and the JUnit testcase for that check and width is an `<error>`, not a pass (D140).

## Severity and gating

| Check | Severity | Gates |
| --- | --- | --- |
| `overflow` | high | yes |
| `duplicate-requests` | medium | yes, except with `--dev-server`; only requests to the page's origin and `apiOrigins` count by default |
| `console` | high for uncaught exceptions and unhandled rejections, medium for `console.error` and for an exception thrown by another origin's script | yes, except an exception thrown by another origin's script and what an embedded frame of another site writes or refuses ([below](#console)) |
| `failed-requests` | high for document, script, stylesheet, fetch and XHR requests and CORS blocks; medium for other resource types; low for `/favicon.ico` | yes, except `/favicon.ico`, what another site refuses, and a 401 to a visitor who is not signed in ([below](#failed-requests)) |
| `a11y` | the axe impact: critical is critical, serious is high, moderate is medium, minor is low; [three rules](#a11y) always read low | none by default; critical and serious by axe impact with `checks.a11y.gate: true` |
| `broken-links` | medium | yes |
| `vitals` | no findings | never |
| `perf` | info or low for an audit; medium for a [budget](specs.md#budgets) | an audit never, except `slow-load` and a finished `slow-request` to the app's own origin or an `apiOrigins` origin, over the fail limit (10 s by default), and `slow-load` only when both loads are over it; a budget only with `perf.gateBudgets: true`; nothing with `--dev-server` |
| `security` | info to high, by rule ([security](#security)) | never |
| `layout` | medium ([layout](#layout)) | never |

A finding gates when its check marks it as gating, it is `new` (not suppressed and not in the baseline), and it does not come from a draft spec. One gating finding makes the run exit 1.

## Ways to silence a finding

| Way | Where | Use it when | In the report |
| --- | --- | --- | --- |
| Spec file | `checks.<check>` in the spec ([specs.md](specs.md)) | it belongs to one page you have a spec for | `suppressed`, with the pattern |
| Config rule | [`ignore`](config.md#ignore) | it is a kind of finding (a text, a rule, a set of routes), findings to come included, also in a crawl with no specs | `suppressed`, by the config |
| Ignore file | `smokejumper/ignore.json`, written by [`smokejumper ignore`](cli.md#ignore) | it is this one finding you have seen, on its page or everywhere | `suppressed`, by the file |
| Baseline | [`smokejumper baseline`](cli.md#baseline) | an app with many old findings: record them all, fail on new ones | `baseline`: known, not ignored |

- When several apply, the spec file wins, then the ignore file, then the config rule. An ignored finding that is also in the baseline is ignored, and `baseline` does not record an ignored finding.
- An ignored finding never gates and counts as suppressed everywhere: the exit code, the counts, `summary.md`, the pull request comment, `junit.xml` and a comparison ("ignored now").
- Ignore one finding only when you know why it is fine; say so in the reason. To stop looking at a page altogether, use [`exclude`](config.md#exclude) instead: an excluded page is not checked at all.
- A page that did not load is never ignorable. A secret in a URL or a page, and a page that scrolls sideways as a whole, are ignorable on their own page only.
- To write the ignore file from `report.html`: the **Ignore** button collects findings and writes the `smokejumper ignore` command to paste; [`smokejumper report --live`](cli.md#report---live) serves the page on your computer with a **Save** button that writes the file.

## Page findings

Three findings are made by the page pass itself, not by a check. They have source `page` (not a check id), severity high and gate like any finding (when new, on a spec that is not a draft), and take the route of the page:

| Message starts | When | Target |
| --- | --- | --- |
| `Page did not load:` | The navigation failed twice (an unreachable server, a reset, the 30 s timeout), so there is no page to check. | `unreachable` |
| `Page was redirected to the login page` | The page landed on a path in `loginPaths` that it did not ask for. For a spec with `auth`, the sign-in is first refreshed once and the page tried again ([config.md](config.md#auth-sign-in-states)). When the state has no `setup` script, the message ends with `Run smokejumper auth from-chrome <name> to sign in again.` | `redirected-to-login` |
| `Page was redirected to another origin` | The page landed on another origin. | `redirected-offsite` |
| `Page was redirected to another path` | A page of a spec with `auth` landed on another path of its origin that is not in `loginPaths`: most likely a sign-in page after the saved login expired. Not refreshed. Write the final path as the spec's `route` or `url` if the redirect is normal. | `redirected-elsewhere` |

No check measures a page that landed somewhere else (`collect` and `evaluate` are skipped), and a page that never loaded has no page to scan (only what the listener checks saw is reported), so neither can pass as clean. A flows pass whose page did not load, or landed elsewhere, records each of its flows as `error`. Not suppressible: `checks` has no key for them. See [config.md](config.md#loginpaths) and [report-schema.md](report-schema.md).

## One row per fix: a defect that a template repeats

A footer with a contrast problem is one defect on every route, and it has one fix; so is a header that no route sends, which the `security` check reports as one row. Each finding also carries a `groupKey`: a sha256 of the check, the normalised target and the rule (`details.ruleId`: the axe rule id of `a11y`, the rule of `perf`, `security` and `layout`; empty for a check that sets none), without the route. An `a11y` finding is keyed by what one fix repairs instead of its element: the colour pair of a `color-contrast` finding, else the shape of its selector, its last three parts. A shape folds to `*` only what differs between rows or builds: numbers and hash-like parts in ids and class names, positions, and most attribute values. It keeps the values of `name`, `type`, `src`, `alt`, `for`, `role` and `aria-label`, and an `href` value when no class and no parent part is left, so two different fields or images have two `groupKey`s (the readable formats join some of those into one card, see below). A sideways scroll that names an element is keyed by its tag, left edge, right edge and screen width: eight note boxes (`aside`) of different colour classes that stick out alike are one row. A `div` or a `span` must have its classes or its id in common too (D457). Where nothing but `*` would be left (or the selector is over 2,000 characters), the finding's own target is the key. It also carries `details.oldGroupKey`, the key of the version before, so that an `everywhere` entry saved then still applies. That key is kept for one release only, so save such an entry again. The Overview and Findings tabs of `report.html` and the PR comment show one row per `groupKey`, with `seen on N routes` and a folded list of those routes; the row gates when any of its findings gates, its viewports are the union of theirs, and its message, element and evidence come from the first finding in report order, except that a card of `report.html` under a route filter, a width or a search takes them from the first finding that passes all of those. `report.json` keeps every finding with its own fingerprint, so `summary.findings` and the baseline are unchanged (the fingerprint still includes the route, and the `groupKey` never feeds it). `flow` and `page` findings are the exception: their `groupKey` also holds the route, because their target (`flow:<id>:<step>`, `unreachable`) is the same on routes that fail for unrelated reasons, so each is its own row. The readable formats join further (D472): accessibility groups of one rule and one status whose elements are likely one component are one card, as for one label fault on every field of one filter list. Their tag, `type`, `role` and classes must be the same (a run of three or more digits in a class name does not count), and one of two things too: a class that names a component of the app, or the same `name` up to its numbers. A class names a component when it has two words or more and one of them is neither a utility nor a framework word: `facet-box` does; `form-control`, `w-full`, `input`, `MuiInputBase-input` and a class with `:` or `[` do not. An image needs the same `src` instead. Where neither can be told, and for `color-contrast`, the elements stay two cards. The card lists every element, the PR comment row lists up to 10 and counts the rest, and "Everywhere" under Ignore takes one entry for each `groupKey` of the card; when that is more than one, the choice says how many. `report.json` and every `groupKey` are unchanged. A report written before `groupKey` existed shows one row per finding, unless this rule joins them. Two findings on one route with the same target but a different rule share a fingerprint, so they are one finding; the `groupKey` is the one of the first.

## One finding across viewports

Each finding has a fingerprint: a sha256 of the check, the route and a normalised target. Normalising strips origins, replaces query values with `*` and hash-like path segments (build chunk names) with `:hash`, and removes CSS-module class hashes, while keeping digits, so `/blog/post-1` and `/blog/post-2` stay distinct. The viewport is not part of it, so the same problem at 375 and 768 px is one finding with `viewports: [375, 768]`. Its message, element and evidence come from the narrowest viewport and its severity is the highest one seen. The report's `id` is the first 12 characters of the fingerprint, and the baseline matches on the fingerprint. The trade-off: a known finding that spreads to another viewport is not new.

## overflow

Detects horizontal layout breakage:

- **Sideways page scroll.** The document is wider than the viewport (`scrollWidth > clientWidth + 1`) and neither `html` nor `body` hides horizontal overflow. The finding names the cause, up to 10 per page: the outermost elements that extend past the right edge. What is inside a button, a link or a `summary` stands for that control, once. Elements of the same tag and class list are one finding, named by the first, with `details.sameKind` = how many more, and its message ends `(and 7 more like it)`. The element that reaches farthest, whatever its kind (a `pre`, a `code` box or a carousel that nothing clips), is named too when it reaches at least 40 px past every one of these, and always when none of them is left; only when there is no such element either does the finding name `html`. Nothing inside a box fixed to the screen is named: it cannot widen the page. Message: `Page scrolls sideways at 375px: table.compare extends past the right edge (to 912px)`.
- **Clipped text.** An element with `overflow-x: hidden` or `clip` whose content is wider than its box, holding visible text that extends more than 1 px past its right edge. Message: `Text is clipped horizontally by div.card (content is 420px wide in a 343px box)`.

Built-in false-positive rules:

- Horizontal only: text clipped vertically (a "read more" box, a collapsed accordion) is never flagged.
- A box whose content the reader moves does not clip it: it has a `scroll-snap-type`, or it is a carousel with arrows. That needs both of these. The box holds at least two items side by side (wrappers such as a slide track are looked through). And an arrow is visible in the box or in one of its two nearest ancestors (below the `body`): a `button`, `[role=button]`, `summary` or a link with no address or an in-page one, whose name is at most three words with `next`, `prev`, `previous`, `forward` or `back` among them, or whose class has such a word while it has no text. A control inside a `nav`, or inside an element whose class or label says pagination or breadcrumb, is not an arrow. So a "Back to blog" link, a paginated list's "Previous / Next" and a "Money-back guarantee" link silence nothing.
- Skipped: anything inside a carousel (`[aria-roledescription*="carousel"]`), `pre` or `code`; screen-reader-only elements (boxes of 1 px or less, or absolutely positioned and clipped with `clip: rect(0 0 0 0)` or `clip-path: inset(50%)`); anything inside a horizontal scroll container (`overflow-x: auto` or `scroll`). Clipped text also skips form controls (`input`, `select`, `textarea`, `button`) and text truncated on purpose (`text-overflow: ellipsis`, `-webkit-line-clamp`). Page scroll also skips elements that are hidden, inside a box fixed to the screen (`position: fixed` with no transformed ancestor) or inside a clipping ancestor; a form control that itself reaches past the edge is named.
- The re-check after 1 s drops anything that was not there both times. A page that scrolls sideways both times, but by no element that is in both (a ticker that is drawn anew, say), is reported as one finding on `html`; that one is suppressed only when `ignore` entries cover every element of both scans.

Suppress with CSS selectors in `checks.overflow.ignore` ([specs.md](specs.md#overflowignore-css-selectors)). `details` holds `kind` (`page-scroll` or `clip`), `viewportWidth`, the measured widths, for an element that makes the page scroll its `tag` and `leftEdge`, and, where it applies, `sameKind`. An `ignore` entry never takes a live element with it: ignored and unignored elements of one kind stay apart.

Limits: at most 5000 elements are examined per page; on a larger page the rest are skipped, the pass warns `overflow examined 5000 of N elements`, and findings carry `details.capped`. The page-level finding on `html` cannot be suppressed by naming `html`, except in the case above.

## layout

Advisory: a `layout` finding has severity `medium`, never gates, and is a thing to look at at that width. Two rules (`details.ruleId`), at most 10 findings of each per page:

- **`covered`.** A `position: fixed` or `sticky` box, opaque, visible and at least 40 px high and wide, lies over visible text or a control of the page: at three of the five points of it (the centre and the four inner corners) the box is what is drawn. Opaque means an image, a video, a canvas or a form control, a background colour, or a background picture. An `iframe` counts only with a background of its own or its box's, a gradient with a fully transparent stop does not count, and neither does anything under an `opacity` below 0.9. A box does not cover what is drawn at the centre: what a hit test finds at the corners of a round button is what lies behind it. An element with `pointer-events: none` is read with its clicks on for that moment, so a box behind a disabled button does not cover it either. One finding per box, naming up to three of the covered texts. Message: `div.cookie-banner covers "Start a project" at 375px`. `details.covered` holds the named texts and `details.count` how many are under the box. **A box that shows a button** (a cookie banner, a toast with a close button) hides plain text only until it is closed, so under such a box only controls count. One box is one row on every route: the row is told apart by the box, not by what it covers or where the box stands among its siblings.
- **`spills`.** Text or a control reaches more than 8 px below or beside its block and into the block that follows it (the next sibling). One finding per tag and class list, named by the first, with `details.sameKind` = how many more and `details.past` = the pixels. Message: `Content of div.card reaches 30px past it into the block that follows, at 375px`.

Not reported:

- `covered`: a bar at the top edge that spans at least 90 percent of the width and is at most 20 percent of the height (the page's header); any box while a modal is open (a visible `aria-modal="true"` or modal `dialog`, or a see-through backdrop over the whole screen, whether its colour or its `opacity` makes it so); a box that is the whole screen; an element less than half inside the screen; and an element that the reader can scroll out from under the box, such as a line in the middle of a long page under a cookie bar. So a bar at the bottom is reported where scrolling does not help: over a sticky or fixed control, and over content of a page too short to scroll it clear.
- `spills`: a block that is absolutely positioned, fixed, shifted or transformed, or whose next sibling is; content that a box on the way clips or scrolls; content pulled out with a negative margin; and a floated box that sticks out of its wrapper. A line of text counts no higher than its line height, so a large heading set tighter than its letters is quiet. An inline link or button with no background and no border counts as its lines of text, not its padding, so a padded list of links is quiet.

`covered` looks at the screen as the page loads: what a bar at the bottom hides at the very end of a long page is not seen.

Suppress with CSS selectors in `checks.layout.ignore` ([specs.md](specs.md#layoutignore-css-selectors)); the selector names the covering box or the block that spills. At most 5000 elements are examined per page, and at most 50 fixed or sticky boxes are looked under. Each of the two scans of `layout` has 5 s in the page, each of `overflow` 10 s; a scan that runs out says `layout stopped after 5 s and examined part of the page only` (or `overflow`), and the page's `capped` lists the check, so a finding that is missing is not read as fixed. A selector over 1,000 characters is cut. A page the check cannot read is a warning, and the page's `capped` lists `layout`; it is never `incomplete`.

## duplicate-requests

Detects the same fetch or XHR request, with the same method, full URL and request body, sent two or more times with at least two of them no more than 1000 ms apart. One finding per request, for example `GET /api/cart was requested 2 times within 4 ms`, with `details.count` and the times in `details.atMs`. A request to another origin than the page's names its host (no scheme) in its target (`GET cdn.example.com/x`) and its origin in the message, so it never shares a finding with the same path on the page's own origin.

Built-in false-positive rules:

- Only fetch and XHR count: documents, scripts, images and the like never do.
- Only the app's own requests count: those to the page's origin and to `apiOrigins`. A third party's beacon or analytics call fired twice is not the app's defect (D157). Set `checks.duplicate-requests.crossOrigin: true` in a spec to count every origin ([specs.md](specs.md#duplicate-requestsallow-and-failed-requestsallow-request-patterns)).
- Prefetches are dropped: requests with `Purpose: prefetch`, `Sec-Purpose: prefetch` or `Next-Router-Prefetch: 1`.
- Retries are dropped: a request that follows a 5xx answer or a network failure of the same request.
- The hops of one redirect chain are one request: a redirect back to the same address is not a repeat (D458).
- A repeat is within one load of the page (D470). A page that is loaded again asks for its data again: a flow loads its start page, and a first step `Go to` the same page loads it once more. A change of address without a load (`history.pushState`) starts no new one, and neither does a navigation that leaves the page where it is: an answer of 204 or 205, the redirect itself, a download, or a load that is broken off.
- Polling is dropped: three or more requests whose gaps are each within 20% of their median gap, with a median of at least 200 ms. The times are those of the sends, as near as they are known, so a busy computer does not make an even poll look like a duplicate. A run that signs in or sends HTTP access, and a flow, holds each request until it is checked, and a request with no answer has only the time it was heard of: there a very busy computer still can. Two calls less than 100 ms apart are never taken for polling.
- With `--dev-server` the findings are still reported, but never gate (`details.devServer: true`): React StrictMode runs effects twice in development.

Suppress with request patterns in `checks.duplicate-requests.allow`.

Limits: the check sees the requests made during the page pass, from navigation until the checks finish. Whether the target is a development server is not detected; pass `--dev-server` yourself.

## console

Detects `console.error` messages (medium) and uncaught exceptions and unhandled promise rejections (high), which look the same to the browser. An exception whose top stack frame is a script of another origin is medium and never gates, with that script's origin in `details.scriptOrigin` (D157); an origin listed in `apiOrigins` counts as the app's own, so an app that serves its bundle from a CDN or asset host lists that host there to keep its exceptions gating; when the same message is also thrown from the app's own script, the finding is high and gating again. Repeats of one message, with digits normalised, are one finding with `details.count`. Messages: `console.error: <text>` and `Uncaught exception: <message>`, cut at 500 characters.

A `console.error` that is written inside an embedded frame of another site is not reported: you cannot change what that frame logs. A host is of your site when it is the page's origin, is listed in `apiOrigins`, or is under the registrable domain of either. The domain is read without a public suffix list, as the last two labels of the host, or three under a two-letter country code (`example.co.uk`); an IP address and a one-word host name stand for themselves, on any port; `localhost`, `127.0.0.1`, `0.0.0.0` and `[::1]` are one site. The document of the frame says which it is; only a message that stands at an address of another site is asked about, and one whose document gives no answer within 2 s is kept. At most 200 messages of a page are asked about. A later one that stands at an address of another site is reported and does not gate, and the message says so; so an app that serves its own bundle from a host outside `apiOrigins` loses the gate for what that bundle writes past 200. What your own page writes is reported whatever host the script came from, and so is every exception, in a frame too.

Built-in ignores:

- `Failed to load resource` lines: failed-requests reports those requests, so a 401 you allowed there cannot come back as a console error.
- CORS block messages: failed-requests reports them.
- `ResizeObserver loop` messages.
- Messages from browser extensions (`chrome-extension://`, `moz-extension://`, `safari-web-extension://`).
- The opaque cross-origin `Script error.`.

Suppress with message patterns in `checks.console.ignore`. A pattern covers only the texts it matches: digits are folded out of a finding's identity, so two texts that differ only in digits are one finding, and it stays open, and shows the other text, while one of them is not matched.

Limits: `console.warn`, `console.info` and `console.log` are not checked. Errors thrown by scripts from other origins are reported with their real message, as medium non-gating findings. **Known limit:** a bundle that the app serves from another origin (a Next.js `assetPrefix`, CloudFront or S3, a Vite `base` on a CDN) is "another origin" too, so every uncaught exception it throws is medium and the run passes until that host is listed in `apiOrigins`. The top frame is read from the stack of the error, so an exception that a third-party script throws from inside an app callback (the app's frame on top) still gates, and one thrown with no readable stack counts as the app's. A `console.error` written by the document of an embedded frame of another origin of your site does not gate (one of another site is not reported, above), and neither does the browser's X-Frame-Options refusal of a frame when every page of that site that answered was a 403 or a 429 (D454); the message says why. A `console.error` from a script of another origin on your own page still gates.

## failed-requests

Detects, for requests to the page's own origin:

- A response with status 400 or more, for any resource type: `GET /images/missing-product.png returned 404 (image)`.
- A request that fails at the network level, except `net::ERR_ABORTED`, which a navigation causes when it cancels requests: `GET /api/stock failed: net::ERR_CONNECTION_REFUSED (fetch)`.
- A CORS block, read from Chromium's console message, whose blocked URL is on another origin: `Request to https://api.example.com/x was blocked by CORS policy`.

The target includes the status or the network error, so a 404 that becomes a 500 is a new finding. A spec URL that answers 404 is reported here as a failed document request.

Built-in false-positive rules:

- Requests to other origins (analytics, beacons, third-party widgets) are not checked, except for CORS blocks, images that leave a gap (next point) and cross-origin `script` and `stylesheet` requests that fail (a 4xx or 5xx answer, or a network error other than an abort): those break the page, so each is a medium, gating finding whose target is `<METHOD> <host><path> <status or error>` (the host without the scheme, so it never shares a finding with the same path on the page's own origin; the message and `request.url` hold the full URL). Cross-origin fetch, XHR, fonts and media stay ignored. A script or stylesheet that ends in 403, 429, `ERR_HTTP2_PROTOCOL_ERROR`, `ERR_CONNECTION_RESET` or `ERR_EMPTY_RESPONSE` does not gate, and the message says why: the other site may refuse automated browsers (D454). List a host of your own in `apiOrigins` to keep it gating, for example a storage host that answers 403 for a missing file.
- A cross-origin image that fails (a 4xx or 5xx answer, or the browser blocks it) is reported when an `<img>` of the page stands empty for it: finished loading, nothing drawn, not hidden (`display: none`, `visibility: hidden`) not a pixel (a side of 1 px, or a `width` or `height` attribute of 0 or 1 on a side that is drawn at most 1 px: CSS may draw such an image large, as `width: 100%; height: auto` does), not sized to 0 by CSS (`width`, `height`, `max-width` or `max-height`) with a side that is drawn 0, and not parked wholly left of or above the document. So a beacon and a tracking pixel stay ignored. In doubt an image is reported: one that CSS gives 0 and that fills its box all the same (`width: 0; min-width: 100%`), and one left of or above the document inside an element that scrolls or hides what overflows (a list, a carousel), or moved there by a transform. (Chromium ignores a size of 0 on an inline image with alt text and draws the text, so that one is reported.) The finding is medium and does not gate, unless the origin is in `apiOrigins`. Only images that have failed by the end of the page load are looked at, not one that fails later: in a flow the page is read before the first step, so an image that fails during a step is never reported. Not looked at either: CSS background pictures and images inside a shadow root or a frame. If the page cannot say which images stand empty within 5 s, they are left out with a `warning:` line, and everything else the check heard is still reported.
- A GET by fetch or XHR to the page's own origin that answers 401 does not gate when the run has no sign-in and no `http` access: the server may rightly answer so to a visitor who is not signed in (D455). A request that sends a credential in an `authorization` header always gates (an empty header or `Bearer null` is none). In a flow the rule holds until the flow sends the app a request that writes (`POST`, `PUT`, `PATCH`, `DELETE`), such as a sign-in form, or one that carries a token header (`authorization`, `x-auth-token`, `x-access-token`, `x-session-token`); from then on the 401 gates. A sign-in that only sets a cookie when the browser opens an address (a GET callback from an identity provider) is not seen, and neither is a form sent to another host of your app unless `apiOrigins` lists that host, so a 401 after it does not gate. It gates in any run that signs in.
- Prefetch requests are ignored (`Next-Router-Prefetch: 1`, `Purpose: prefetch`, `Sec-Purpose: prefetch`). A dead `next/link` is reported once, by broken-links, not again by its prefetch.
- A missing `/favicon.ico` is low and never gates.

Suppress with request patterns in `checks.failed-requests.allow`, for example `GET /api/orders 401`. Patterns never suppress CORS findings.

Limits (D96): in a Next.js app, a `<Link>` prefetch can preload an eager image of the linked page, so a broken image can also be reported on the route that links to it. It is a real failed request on that page, on the wrong route; telling preloads apart needs the request initiator, which is left for later.

## a11y

Runs axe-core with the rule tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and `best-practice`, and reports violations only. axe is injected as source text, so the page's Content Security Policy cannot block it; a run longer than 15 s becomes a warning.

The scan makes no request of its own: it reads the page as it stands, and only waits for audio and video to say how long they are.

One thing axe reports is left out: `aria-hidden-focus` on a focus guard, the element a dialog or a menu puts at its ends to keep the focus inside. It is a `div`, `span` or `button` with `aria-hidden="true"` that takes the focus (a `div` or a `span` by a `tabindex` of its own), holds no element and no text, and is at most 1 by 1 px. It has no `aria-label`, `aria-labelledby` or `title`, and is not editable.

Three rules read `low` whatever axe's impact: `landmark-unique`, `region` and `scrollable-region-focusable`. Whether one fails a run under `checks.a11y.gate` still follows the impact, so `scrollable-region-focusable` (serious) still does. A `color-contrast` finding says what was measured, at the end of its message and in `details.contrast`: `(2.16:1, needs 4.5:1)`, and `{ ratio, needed, fg, bg }`.

There is one finding per rule and element, so a suppression or the baseline can target one element. The report lists every `new` element and caps the rest, those in the baseline or suppressed, so that a rule has at most 10 elements per route (`details.omittedNodes` counts the ones left out); a new element is never cut, however many known ones come before it in the page (D174). Message: `<help text> (<rule id>) at <selector>`; `details` holds `ruleId`, `impact`, `helpUrl` and the element's HTML (first 200 characters).

No violation fails a run by default (D408): critical, serious and moderate ones are listed as Should fix, minor ones as Worth a look. With [`checks.a11y.gate: true`](config.md#checks) in the config, critical and serious violations gate.

Suppress with `rule-id` or `rule-id <selector>` in `checks.a11y.ignore`.

Limits: an element inside a shadow root can only be suppressed by a bare rule id.

## broken-links

Checks every same-origin `a[href]` on the page (http and https, hash removed, each URL once) and reports a link whose target answers 400 or more, except 401, or cannot be reached: `Link to /blog/missing-post returns 404`, or `Link to /x could not be reached (<error>)`. A 401 means the page exists and wants credentials (a basic-auth demo, a members area), so it is not reported. One finding per link path and query, with the first matching anchor as its element.

Each URL is requested with HEAD first, then GET when HEAD fails or answers 400 or more, following up to 5 redirects by hand and stopping at the first redirect to another origin, which is not requested (the link counts as answered with that 3xx), with a 10 s timeout. Results are shared across the run per sign-in state, and six links are checked at a time.

Built-in rules: paths excluded by default (`**/logout*`, `**/log-out*`, `**/signout*`, `**/sign-out*`) or by `crawl.exclude`, the config's `exclude` or `--exclude` are never requested, in `crawl` and in `run`. Nor is a link whose query makes a visit do something, such as `?add-to-cart=5` ([`crawl.excludeQuery`](config.md#crawl)), or, in a crawl that obeys `robots.txt`, a link its rules leave out ([cli.md](cli.md#crawl)).

Suppress with path globs in `checks.broken-links.ignore`.

Limits: links to other origins are not checked, a link that redirects to another origin is not followed (a dead target behind it is not reported), and only anchors count (not images, scripts or buttons).

## vitals

Records page metrics and makes no finding itself, so it never gates. A spec's [`budgets`](specs.md#budgets) on `lcpMs` or `cls` are the exception to "metrics only": the `perf` check reads the same measurements and raises a finding when one is over its budget ([perf](#perf)). Each page pass gets `pages[].metrics` in `report.json`, also shown in the Vitals table of the Performance tab and the Routes tab of `report.html`:

| Metric | What it is |
| --- | --- |
| `lcpMs` | Largest Contentful Paint: the last candidate before the checks run, in ms; `null` when there was none. |
| `cls` | Cumulative Layout Shift: the largest session window (gaps under 1 s, at most 5 s long), 4 decimals. |
| `inpMs` | Interaction to Next Paint: the slowest interaction, in ms; `null` without interactions. Page passes never interact, so it is `null` today. |
| `ttfbMs` | Time to first byte: the navigation's `responseStart`, in ms. |

The `perf` check adds one more to the same `metrics`: `loadMs`, the page load time in ms that [`slow-load`](#slow-loads-and-slow-requests) judges; `null` when the load had not ended or could not be read.

The metrics cover the time from navigation to the moment the checks measure the page (after network idle plus 500 ms). There is no default threshold: only a spec's `budgets` give one.

## perf

Performance audits, advisory, and a spec's budgets. Every audit finding has `source: 'perf'`, severity `info` or `low`, and `gating: false`: it never fails a run. The exception is the two time rules: `slow-load` (the page's `loadEventEnd`) and `slow-request` have severity `medium` over the warn limit and `high` over the fail limit (a `slow-request` to another site stays `medium` in the warn band: it never gates), and over the fail limit (10 s by default, `perf.slowFailMs`) a `slow-load` finding, and a finished `slow-request` finding to the app's own origin or an `apiOrigins` origin, gates; with `--dev-server` they never gate. A budget finding has severity `medium` (see [Budgets](#budgets)). The check always runs, on every page pass of `run`, `crawl` and `baseline`; there is no switch to turn it off (suppress a rule with `checks.perf.ignore`). Its findings appear as rows in the Findings and Performance tabs of `report.html`, in `summary.md` and in the pull request comment, `summary.findings` counts them, and `baseline` records them. The JUnit file lists only gating findings, so it does not change unless a budget, a `slow-load` or a `slow-request` gates.

Nine audits (the two time rules, [`slow-load` and `slow-request`](#slow-loads-and-slow-requests), come after them): six read the request log of the page pass (sizes, headers, timing and Resource Timing, see [cli.md](cli.md#the-run-directory)), two read the images of the page and one reads JavaScript coverage. "Own" means the page's origin or one of `apiOrigins`. Only a 2xx response counts, except where the row says otherwise. Sizes are in KB with one decimal; 1 KB is 1,024 bytes. Each threshold is a `perf` config key ([config.md](config.md)).

| Rule | Severity | Fires when | Message |
| --- | --- | --- | --- |
| `uncompressed-text` | low | An own response over `uncompressedTextMinKb` (default 10) of a text type (`text/*` except `text/event-stream`, JavaScript, JSON, XML, SVG, a web manifest, or any `+json` or `+xml` type) has no `content-encoding` (or `identity`) and did not come from the cache. | `<path> (<type>, <n> KB) was sent without compression` |
| `no-cache-static` | info | An own GET of a script, stylesheet, image, font or media file has no `Cache-Control` header, or one with the `no-store` directive. | `<path> has no Cache-Control header` or `<path> is served with Cache-Control: no-store` |
| `large-js` | low | A script, from any origin, transfers more than `largeJsKb` (default 300). | `<path> transfers <n> KB of JavaScript (over <largeJsKb> KB)` |
| `heavy-page` | low | The page's requests, of every origin and every status, transfer more than `heavyPageKb` (default 3072) in all. One finding, target `heavy-page`. | `The page transfers <n> KB in <count> requests (over <heavyPageKb> KB)` |
| `slow-api` | low | An own fetch or XHR that got a response (any status) takes more than `slowApiMs` (default 1000). A call that is also slow enough for `slow-request` has to be over `slowApiMs` again on the second load, where one can ask it ([below](#slow-loads-and-slow-requests)). One finding per method and path, the slowest. | `<METHOD> <path> took <ms> ms (over <slowApiMs> ms)` |
| `render-blocking` | info | A script, from any origin, that blocks rendering from the head; or such a stylesheet above `renderBlockingCssKb` (default 20). A `defer`, `async` or module script does not block. | `<path> is a render-blocking script in the head` or `<path> is a render-blocking stylesheet of <n> KB (over <renderBlockingCssKb> KB)` |
| `oversized-image` | low | An `<img>` whose natural pixels (width times height) are more than `oversizedImageRatio` (default 4) times the pixels it is shown at (rendered area times the device pixel ratio squared), whose body is over `oversizedImageMinKb` (default 50), and for which a right-sized file would save at least 100 KB by estimate (the body times the share of its pixels that are not needed). The finding carries the image's `selector`. | `Image <path> is <w>x<h> but shown at <w>x<h> (<ratio> times the pixels needed), <n> KB` |
| `lazy-offscreen` | info | An `<img>` without `loading="lazy"` that starts more than two viewport heights down the page (measured when the checks collect) and whose body is over `lazyImageMinKb` (default 10). Carries the `selector`. | `Image <path> starts <top> px down the page and has no loading="lazy"` |
| `unused-js` | low | A script of the site (not of another site, as [console](#console) tells one; its size still counts in `large-js` and `heavy-page`) with more than `unusedJsPercent` (default 60) of its bytes never run **and** more than `unusedJsMinKb` (default 250) of them unused. At the widest viewport of a page only. | `<path> is <p>% unused on this page (<unused KB> KB of <total KB> KB)` |

The audits read `http:` and `https:` addresses only: a `blob:` or `data:` address is made in the page and has no server or header to judge. A static asset is a resource type, not a file-name pattern (build chunk names are not always hex). `no-cache-static` and `uncompressed-text` look only at the app's own responses: a third party's files are not the app's defect. A request to another origin names its host in the message and the fingerprint (`cdn.example.com/v.js`).

The image audits join each `<img>` to the request log by its source URL and need a 2xx entry with a body size. An image with no such entry (a `data:` or `blob:` source, a lazy image that never loaded, a 404, a failed request), a vector image (`image/svg*`), an image that did not load (natural width 0) and an `<img>` with no source give no finding. `oversized-image` ignores an image shown at 0x0.

`unused-js` runs the browser's JavaScript profiler, so it runs only at the widest viewport of a page (the other viewports load the same scripts) and not with `--dev-server`. It audits the scripts the request log lists as `script`; an inline script is not audited. The unused-bytes floor is a noise floor: a framework's largest chunk is usually 60 to 70 percent unused on any one page but is small in bytes, and a floor on bytes keeps it silent. If the profiler or the image read fails (another check already runs the profiler, the page closes), the run gets a warning (`perf: JS coverage unavailable: <reason>` or `perf: images could not be read: <reason>`), the audit that failed reports nothing, and the page is not marked incomplete (nor is it when a page stops answering: `perf` is advisory, see the stall paragraph under security).

With `--dev-server` six audits are skipped, because a dev server serves unminified, uncompressed, uncached files by design: `uncompressed-text`, `no-cache-static`, `large-js`, `unused-js`, `render-blocking` and `heavy-page`. `slow-api`, `oversized-image` and `lazy-offscreen` still run. `details.devServer` says which.

`details` is `{ ruleId, actual, threshold, unit, url?, devServer }`: the measured value and the limit it went over, in `unit` (`bytes`, `ms`, `ratio` for `oversized-image`, `px` for `lazy-offscreen`, `percent` for `unused-js`). The finding's fingerprint is made from `<ruleId> <path>` (`<path>` is `pathname` and query, with the host in front for another origin); the report shows the rule in `details.ruleId`. Chunk URLs change with each build, so a baseline entry for one does not survive a rebuild: suppress with a glob instead.

Suppress with `checks.perf.ignore`: `<rule>` or `<rule> <path glob>`, for example `large-js /_next/static/chunks/*.js` ([specs.md](specs.md#perfignore-audit-ids)). A pattern with no glob suppresses every finding of that rule; a page-level finding (`heavy-page`) has no path, so only a bare rule id suppresses it.

### Slow loads and slow requests

Two more rules, `slow-load` and `slow-request`, time the page and its requests. They use two limits: `perf.slowWarnMs` (default 5000) and `perf.slowFailMs` (default 10000), see [config.md](config.md#perf).

**`slow-load`** measures the `loadEventEnd` of the page's navigation entry: the milliseconds from the start of the navigation, redirects included, until the load event has finished. It does not include the network idle wait, the settle time, or anything fetched after the load. A value of 0 means the load had not ended or was not read, and gives no finding. When the page cannot be read, the run gets the warning `perf: the load time could not be read: <reason>` and no `slow-load` finding; `perf` never makes a pass incomplete. The target is `slow-load warn` or `slow-load fail`.

**Slow is reported only when it is slow twice.** When the first load is over `slowWarnMs`, or a `GET` or `HEAD` request of the page is slow enough for `slow-request`, the same address is loaded once more, in a new page of the same browser context (the same sign-in and guards), with the cache off and a time limit of `slowFailMs` plus 5 s. A page that loads within `slowWarnMs` the second time has no `slow-load` finding, and a `slow-request` candidate that the second load gets within the limit has no `slow-request` finding, and none of `slow-api` when it gets it within `slowApiMs`. A page over `slowFailMs` once and only over `slowWarnMs` the second time is a `warn` that does not fail the run: `Page took 10.7 s, then 6.0 s on a second load`. Over `slowFailMs` both times the finding fails the run and says both times. A request follows the same rule: over the fail limit both times it fails the run, and once over it and once between the limits it warns (`... 7.0 s on a second load, so it does not fail the run`). The times of the first load stay in `details.actual`, in the request log and in the metrics; `details.secondMs` of a `slow-load` is the second page time, and `pages[].metrics.loadMs` is the lower of the two. A slow API call alone (`slow-api`, under the limits of `slow-request`) is no reason to load the page again: it is judged by the first load.

The second load waits for each slow request until it has ended or has been open for longer than the limit it went over, and waits up to 3 s to see it asked at all. A request is the same one when method and address match, or else method, origin and path (a cache-busting query changes on every load).

What the second load cannot say is reported as the first load measured it: a request it does not ask (one made on a click or in a flow), one that is not a `GET` or `HEAD`, one to a sign-out or delete address or with a parameter of `crawl.excludeQuery` (the second load does not send it), one that fails or answers with another status, one that is still open when the second load stops waiting before it has waited the limit, and everything when the second load does not finish, stops answering (every other step of it has a limit of 3 s), gives another document or status than the first (an error page is no faster page), or did not send a request that ran for more than a tenth of the first load (a script at `?action=remove` that holds the page up would otherwise make the second load quick). The two documents are compared by origin and path, not by query. When the second page time is under `slowFailMs`, a `slow-request` to the app's own origin that the second load says nothing about, for an address the page asked for before its first load ended, is a `warn` that does not fail the run. There is no second load with `--dev-server`, once `--max-minutes` is used up, when the load time could not be read, or for an address, asked or landed on, that has a destructive word in its path (`logout`, `unsubscribe` and the others of signed-in safety) or a parameter of `crawl.excludeQuery` (`?add-to-cart=12`, `?action=delete`). Nothing of the second load is in the request log or in any other check's findings.

**What it costs.** One more load of each page that has something slow, at each viewport where it is slow: the server answers twice and the page's scripts run twice. The second load sends only `GET` and `HEAD` requests, none with a parameter of `crawl.excludeQuery` and none to a sign-out or delete address (an image too; a script, style sheet or font at such an address is asked for only when its file name holds more than the word and no folder of it is one, as `DeleteDialog.js`). The page and its frames connect no WebSocket and `window.open` does nothing, so a `POST`, a beacon or a socket message that they send when they load is not sent again. Two things these limits do not reach: a worker (a dedicated, shared or service worker) keeps a real WebSocket and sends its own requests, and a tab that a form or a link with `target="_blank"` opens has no guard. A `GET` that changes something and says so in neither way does run twice, a one-time link among them.

The page's own document has no `slow-request` of its own when `slow-load` reports the page: its time is in the load time.

**`slow-request`** measures the time of one request, from its start to its end, for every origin. The target holds the band, the method, the host (for another origin) and the path, and never the query, so a cache-busting parameter does not make a new finding in every run: `slow-request warn GET /api/x`. The band is part of the target, so a warning that was baselined and then grows past the fail limit is a new finding and gates.

| What | Band | Severity | Fails the run |
| --- | --- | --- | --- |
| a page load, or a finished request, over `slowWarnMs` and up to `slowFailMs`, and over `slowWarnMs` again | `warn` | medium | no |
| a page load over `slowFailMs`, both times | `fail` | high | yes, unless `--dev-server` |
| a page load over `slowFailMs` once, and between the limits on the second load | `warn` | medium | no |
| a page load or a request over `slowWarnMs` once, and within it on the second load | no finding | | no |
| a finished request over `slowFailMs`, both times, to the page's origin or an `apiOrigins` origin | `fail` | high | yes, unless `--dev-server` |
| a finished request over `slowFailMs` to any other origin | `warn` | medium | no |
| a request that had no response at all when the pass stopped waiting, after `slowFailMs` (any origin) | `warn`, `details.pending: true` | medium | no |

A `slow-request` never counts a failed request (`failed-requests` owns it), a request of resource type `media`, a stream, or a path of `perf.longRequests`. A stream is a response whose content type is `text/event-stream` (read when the response starts, so a stream that never ends is known as one) or a request of resource type `eventsource` or `websocket`; nothing else is a stream. A request to a path of `perf.longRequests` is never counted and never waited for. A `fetch` that streams a body of another content type is judged like any request: once its response has started it is not warned about while open, a stalled body is not reported, and it can fail once it has finished over `slowFailMs`; list its path in `perf.longRequests`. Flows are not covered: only page passes are timed.

When the network does not go idle within 10 s, the page pass waits for each request that has had no response yet, until it has finished or has been open for `slowFailMs` plus 1 s, so a page like that takes up to 11 s longer per pass. A request that has had a response is waited for only 1 s after the response (D313). A request that is still without a response then is the `pending` warning (`<METHOD> <path> did not finish within 10 s`); a request that started during the wait is judged only if it finished.

One slow image gives two findings on its page, a `slow-load` and a `slow-request`: two rules, two targets, one cause. They are not merged. A request that `slow-request` reports is not reported again as `slow-api`. A request that `slow-request` does not count (a stream, or a path of `perf.longRequests`) can still be a `slow-api` tip, which never fails a run.

With `--dev-server` both rules still run but never gate: a page or request over the fail limit only warns. The ladder for a page is: over 5 s warn, over 10 s fail, and a navigation that does not finish in 30 s twice is `Page did not load` (the `perf` check does not run on such a page).

Suppress one request with `checks.perf.ignore`, for example `slow-request /api/events*` in one spec, or list the paths of an app's long polling in `perf.longRequests` (works for a crawl too). A listed path is not counted by `slow-request`, but the `slow-api` tip can still name it when the call is slow; ignore `slow-api` too for a path you accept.

### Budgets

A spec's [`budgets`](specs.md#budgets) add up to four rules, checked at every viewport of the page and strictly "over": `budget-lcp` (`LCP <n> ms is over the budget of <b> ms`), `budget-cls` (`CLS <n> is over the budget of <b>`), `budget-transfer` (`The page transfers <n> KB, over the budget of <b> KB`) and `budget-requests` (`The page makes <n> requests, over the budget of <b>`). The target is `budget:<key>`, the severity `medium`, `details.unit` `ms`, `score`, `bytes` or `count`. Transfer and requests come from the page's request log, so they count every origin and every status, as `heavy-page` does. LCP and CLS come from the same page observers as `vitals`; the `perf` check installs them only when a budget names `lcpMs` or `cls`, and sharing them with `vitals` changes neither metric. A budget finding gates only when the config sets `perf.gateBudgets: true`, the spec is `approved` and the run is not `--dev-server` ([config.md](config.md#perf)): timing budgets are noisy and can fail a build that changed nothing. A page with no LCP (nothing to paint) cannot be over an `lcpMs` budget: the run gets `perf: no LCP was measured, so the lcpMs budget was not checked` and no finding. If the page metrics cannot be read, the run gets `perf: page metrics could not be read: <reason>` and the page is not marked incomplete (nor is it when a page stops answering: `perf` is advisory).

### Lighthouse (opt-in)

`run --lighthouse` and `crawl --lighthouse` (or `lighthouse.enabled: true` in the config, [config.md](config.md#lighthouse)) run Lighthouse on each route after all page passes, one route at a time, on the same Chromium the run used. It adds scores and advice to the report. It never gates and never changes the exit code, and `baseline` never runs it.

- **Install.** `lighthouse` is an optional peer of the CLI. `--lighthouse` accepts Lighthouse 13.x from 13.8.0 and is tested with 13.8.0, which is the version to install: `npm i -D lighthouse@13.8.0`. Without it, or with another version, `--lighthouse` exits 2 before any browser starts, with that line. Another version in your project never blocks the install of Smokejumper: only `--lighthouse` needs this one. Lighthouse 13.8.0 needs Node 22.19 or later, while Smokejumper needs only 22.18, which is one reason it is optional.
- **What it does.** One Lighthouse run per route, not a median: scores vary between runs. The form factor is `lighthouse.formFactor` (`mobile`, the default, or `desktop`). The result goes on one page entry of the route: the narrowest viewport's for `mobile` and the widest's for `desktop`. `pages[].lighthouse` holds the four category scores (0 to 1, `null` when Lighthouse gave none) and up to five opportunities, the audits with the largest saving (`details.overallSavingsMs`, else the largest of the LCP, FCP and TBT savings, in ms). The whole Lighthouse result is `lighthouse/<key>.json` in the run directory with the URL credentials and sensitive query values replaced by `REDACTED`, and `report.html` has a `Lighthouse (advisory)` panel in its Performance tab. A page that did not load, a skipped pass and a flow pass get none. One route per distinct URL.
- **Skips.** Each is a line in `report.warnings` and never a different exit code:
  - `lighthouse: skipped: the browser was connected through SMOKEJUMPER_BROWSER_WS and SMOKEJUMPER_BROWSER_CDP_PORT is not set`: a connected browser needs its DevTools port from the environment ([cli.md](cli.md#environment-variables)). A browser the CLI launches gets a port of its own.
  - `lighthouse: skipped: http.headers and http.credentials cannot be limited to the app's origin in a Lighthouse run`: Lighthouse's tab cannot send them to the app's origin only, so they would reach every third party.
  - `lighthouse: skipped <n> route(s): the time budget ran out`: the routes left after `budget.maxMinutes`.
  - `lighthouse: <route>: <first line of the error>`: a route whose run threw; the next route still runs.
  - `lighthouse: skipped <route>: its page is signed in, and the requests of a Lighthouse run cannot be kept from a logout or delete path`: a route whose spec has `auth`, or any route of a crawl signed in with `--auth` or `crawl.auth` (D322); see below.
  - A run that crashed, or had no page that loaded, has no Lighthouse and no warning.
- **Sign-in.** Lighthouse is not run on a route whose spec has `auth`, nor on any route of a crawl signed in with `crawl --auth <name>` or `crawl.auth` (D305, D322). It opens its own tab in the browser's default context, apart from every context of the page passes, and the guard that keeps a signed-in pass from requesting a logout or delete path ([Signed-in safety](cli.md#signed-in-safety)) cannot cover that tab: a page that prefetches a sign-out link would sign the account out with the session. The route is skipped with a warning, its saved state is not read and its setup script is not run for Lighthouse, and no cookie is put in the browser's default context. A route with no `auth`, in a crawl with no sign-in, is measured as before.
- **Security.** With `--lighthouse` the browser listens on a loopback DevTools port (`--remote-debugging-port`) for the whole run, while every page pass runs, not only while Lighthouse does. The port has no authentication: any local process, and any user account on the machine, can connect to `127.0.0.1:<port>`, drive the browser and read the cookies of the signed-in contexts over the DevTools protocol. Chromium's Host and Origin checks stop web pages, not local processes. Do not use `--lighthouse` on a shared host or a CI runner other people can log in to. The port is not opened without the flag.

## security

Seven rules about what a page gives away or leaves open. Advisory: every finding has `source: 'security'` and `gating: false`, so it never fails a run. The check is passive. It reads the response headers, the requests the page made, the loaded DOM and the console of the page pass; it sends no request of its own and tries no attack. A finding here is something to look at, not a proof that the app can be broken into.

| Rule | Severity | Fires when | Does not fire on |
| --- | --- | --- | --- |
| `secret-in-url` | high | A request URL, to any origin, holds a secret of a known shape (the kinds of `secret-in-page`, or a JWT) in its path or in a parameter. Or a parameter with a credential name goes to an origin that is not the page's and not in `apiOrigins`, with a value that is one token of 16 characters or more; under a name that ends in `password`, `passwd` or `pwd`, with any value but `true`, `false`, `yes`, `no`, `on`, `off` or one digit. A credential name is a whole name such as `key`, `apikey`, `auth`, `sig` or `sessionid`; or has `token`, `tokens`, `secret`, `password`, `passwd`, `pwd`, `passcode`, `jwt`, `bearer`, `credential`, `apikey` or `signature` as a word (`access_token`, `clientSecret`); or has `key` beside `service`, `role`, `master`, `stripe` or `user` (`service_role_key`). | A credential parameter sent to the app's own origin or an `apiOrigins` one; `code` and `state` of an OAuth redirect (only a JWT in them, on the app's own origin, is not reported; a secret of any other known shape in them is reported wherever it goes); values that are public by design (`code_challenge`, `nonce`, `sentry_key`, a `pk_live_`, `pk_test_` or `phc_` key, a Mapbox `pk.` token sent to `mapbox.com`, a Google key sent to a Google host); the signature of a presigned URL (S3, Google Storage, CloudFront, Azure) when it is 16 characters or more, though a secret of a known shape in one is still reported; page and idempotency tokens; names such as `author`, `design` or `keyword`; a parameter named `session` alone (D456). |
| `secret-in-page` | high, medium for a Google API key | The HTML of the loaded page, inline scripts included, or a console message holds a PEM private key with its body, an AWS access key id, a GitHub token, a Stripe live secret key, a Slack token or a Google API key. | A JWT; a publishable or test-mode key; a key id that also stands in a `code` or `pre` marked `data-smokejumper-ignore`; a private key header with no key after it. |
| `mixed-content` | high | An `https` page loads an `http:` URL (`src`, `srcset`, `poster`, `data`, a stylesheet, or a request it made), or has a form that posts to one (`action` or `formaction`). | An `http` page; a page whose CSP holds `upgrade-insecure-requests`, under which the browser asks over `https`; a loopback host (`localhost`, `*.localhost`, `127.x`, `[::1]`); a navigation of the page itself. |
| `cookie-flags` | medium | A response of the page's origin sets a sign-in cookie with no `Secure` on `https`; or a cookie named like a session (`session`, `sid`, `token`, `auth`, `oauth`, `jwt`, `sso`) with no `HttpOnly` or no `SameSite` (`Lax`, `Strict` or `None`). A sign-in cookie is one with such a name, one named `login`, `logged_in`, `signed_in`, `remember_me`, `identity`, `credentials` or `.ASPXAUTH`, or one whose value looks like a token: a JWT, a value Express signed, 32 or more hex characters, or 32 or more base64 characters with both cases and a digit. The value is read for its shape only and is not kept. | Every other cookie (a theme, a language, an analytics or consent cookie), whatever it lacks; `HttpOnly` and `SameSite` of names that are no session; CSRF cookies (`csrf`, `xsrf`); a cookie being deleted; a cookie a load balancer or CDN sets (`AWSALB*`, `AWSELB*`, `ARRAffinity*`, `ApplicationGatewayAffinity*`, `GCLB`, `__cf_bm`, `_cfuvid`, `cf_clearance`); a cookie of another origin. |
| `missing-headers` | low | The document response lacks one of the five below. | A run no page of which has something to protect; see below. |
| `open-cors` | medium | A response of the page's origin or an `apiOrigins` one sends `Access-Control-Allow-Origin: *` together with `Access-Control-Allow-Credentials: true`. | `*` with no credentials; an echoed request origin. |
| `server-disclosure` | info | A response of the page's origin sends `X-Powered-By`, or a `Server` or `X-AspNet-Version` header with a version number. | `Server` with no version number. |

`missing-headers` reads the last document response of the page and makes one finding per header:

| Header id | Missing when | Not asked for |
| --- | --- | --- |
| `content-security-policy` | No `Content-Security-Policy` header and no CSP `meta` in the head (`-Report-Only` does not count). | With `--dev-server`. |
| `frame-protection` | No `frame-ancestors` in the CSP header and no `X-Frame-Options`. | |
| `x-content-type-options` | Not `nosniff`. | |
| `strict-transport-security` | No `Strict-Transport-Security`. | On `http`, or with `--dev-server`. |
| `referrer-policy` | No `Referrer-Policy` header and no `referrer` `meta`. | |

The header findings are judged once the run is over, not page by page. They are left out only when every page of the run was read and none has anything worth protecting. Any of these is something to protect, and keeps the header findings of every page:

- a pass with a saved sign-in (`auth`) or `http` access, whatever the pages hold;
- a password, email, telephone or file field, wherever it is;
- any other field a visitor types a value into and that is no search, in a form or not: text, multi-line, number, date and time, web address. A checkbox, a radio button, a slider, a colour, a button and a hidden field are none;
- a form that posts and is no search. A list to pick from (`select`) and an element that can be edited in place (`contenteditable`) count only in such a form, or beside a field that counts: alone they are a theme switcher or a code sample;
- a sign-in cookie (as `cookie-flags` defines it) that a response of the page's origin sets, or an `HttpOnly` one the browser already holds for the page, as in a signed-in run;
- the address of a sign-in or a sign-up, asked for or landed on, whatever the page shows, since it may hold only links such as "Continue with ...". That is a path of `loginPaths`, or one with a whole part that is `login`, `signin`, `signup`, `register`, `sso`, `oauth`, `oauth2` or `auth`, also with `-` or `_` in it (`sign-in`), with a file ending (`login.html`) or behind a `#/`. `/docs/authentication-guide` is none; `/docs/auth` is one, so a documentation site with such a page keeps its header findings.

A field is a search when it is inside `<search>` or `role="search"`, when its type, role, name, id, placeholder or `aria-label` says "search" (`site_search`, `searchbox`, `docsearch` and `storeSearch` do; `research` does not), or when it is named `q` or `query`, or `s` with no other id, placeholder or `aria-label`. A form is a search when every field it holds is a search, or when it has one field and says so itself (inside `<search>`, or by its `action`, id or role); a form with no field, such as one button, is a search when it says so. The fields of an open shadow root count too.

When the run cannot tell, the findings stay. That is so when a page did not load, was refused, landed somewhere else (a redirect to a sign-in page too), moved or redirected to an excluded path, was not reached in time, stalled, or was cut off for `security` (`pages[].capped`), and when the run broke off. It is so too when a page's own document answered 400 or more (404 and 410 apart, which some apps answer their own routes with), and in a crawl when a link answered 401, 403 or 5xx or was sent to a sign-in of another origin: a path of `loginPaths` or `/authorize`, or an address with `client_id` or `SAMLRequest` in its query. A link that answers 404, 429 or another status, leads to a file or cannot be reached, and a page past the page limit, do not count.

When every page was read and none has anything to protect, no header finding is reported: `run.looked.rulesOff` holds `missing-headers`, so `compare` says nothing was compared rather than that a header was fixed, and the run warns `security: no header was judged: no page of this run, as it loaded, had a password field, a form that sends more than a search, or a sign-in cookie, outside frames, or the address of a sign-in`. A run of part of a site (a named spec, `--changed`, a low page limit) is judged by its own pages. The progress line of a page still counts its header findings.

Limits: a page is read as it loaded. A field inside a frame or a closed shadow root, and one that only a journey opens, is not seen, and a page that the run never visits says nothing either way.

The header rules check that a header is there, not how strong it is: `Strict-Transport-Security: max-age=0`, `Referrer-Policy: unsafe-url`, `X-Frame-Options: ALLOWALL` and `frame-ancestors *` count as set. A browser refuses `*` together with credentials, so `open-cors` points at a setting that does not do what it says rather than at an open door.

Every finding has a target, which makes its fingerprint and its row, and a subject, which a suppression glob matches. Neither holds the route, a header value or a cookie value. The target starts with the rule id, so two rules never share a row.

| Rule | Target after the rule id | Subject |
| --- | --- | --- |
| `secret-in-url` | the host and the parameter name (`api.example.com token`), or, for a secret in the path, the host, `/` and the kind (`api.example.com/jwt`) | the host |
| `secret-in-page` | the kind, for example `aws-access-key-id` | the same |
| `mixed-content` | the host, after `form ` for forms | the host |
| `cookie-flags` | the cookie name | the same |
| `missing-headers` | the header id | the same |
| `open-cors` | `same-origin`, or the host of an `apiOrigins` response | the same |
| `server-disclosure` | the header name, in lower case | the same |

`mixed-content` and `open-cors` make one row per host or origin, not per file or path: the message gives the count and the first path.

A message starts with the rule id: `secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED`, `cookie-flags: the cookie "sid" is set without HttpOnly and SameSite`. `details` is `{ ruleId, subject, devServer }`, plus `kind` for a secret and `missing` for a cookie.

**What is printed.** The check keeps no header value and no cookie value. A URL in a message is its origin, its path and the one parameter at fault with the value removed. In that path, a run of 16 or more letters and digits with at least one of each becomes `REDACTED`, as does a segment of 20 or more characters with a `:`, and a segment of 24 or more characters of `A-Z`, `a-z`, `0-9`, `-` and `_` that holds upper case, lower case and a digit. A token of letters only, or one split by `-` and `_` that is shorter than that or lacks one of the three, is shown.

A secret of a known shape (the kinds above, and JWTs) is masked to its first 4 characters and `…REDACTED`, or its part of a URL becomes `REDACTED`, in the reports, the request logs and the progress and warning lines of the CLI, whichever check quotes it, when it is written in one of these forms:

- as it is, also right after an escape such as `\n` and before a long message is cut short;
- cut short by a library, with `...` (axe) or `…` (Playwright's element previews in a flow error): a known prefix in front of the cut is masked from its fifth character to the cut, however far the cut stands from it, up to the longest length of the token (255 characters after `ghp_`, 82 after `github_pat_`, 64 after an AWS or Google key; a Stripe key, a Slack token and a JWT have no limit);
- in a part of a URL, percent-encoded up to 3 times;
- for a private key, with its line breaks real or written as `\n`, `\r`, `\u000a`, `\x0a`, `&#10;`, `%0A` or `<br>`, or with the whole key on one line.

Every rule looks for a secret in the text as it was written, and the text is rewritten once: where two secrets overlap, or stand one after the other with a space, a line break, a comma, `=` or `/` between them, for example a private key that has no `END` line and the token that follows it, the two are masked together. With no separator, or with `_` or `-` (a character of the alphabet of a GitHub token, a JWT and a Slack token) between them, the token starts right after a character of the key body, and the adjacency rule under [Not recognised](#not-recognised) applies. A text is always masked before it is cut, so a secret across a cut is never shown. At most 8 MB of one string are searched, and the rest is not shown; the cut stands before a whole token and before the whole URL whose user info it would split (the text before that URL is kept, with or without whitespace), never inside the user info of one. Screenshots and traces show the page as it is, so a page whose only findings are `security` ones saves no trace.

**Limits.** A page gets at most 20 `security` findings per rule and 60 in all; a warning says how many are not listed. A shown path is cut at 200 characters, a host at 260 and a parameter or cookie name at 80, and every string of `report.json` at 10,000, as are the URL, header, failure and initiator type strings of the request logs. A cut string ends with `…[+<n> characters #<hash>]`, so two long names stay apart; a cookie name that was cut no longer matches a suppression that spells it out. The text of an error in a note is cut at 500 characters, and a URL of more than 8,192 characters in the page's own DOM read is left out of `mixed-content`.

The check does not fail a run. What it cannot read is a warning: a response, or a DOM read that gives no answer in 5 seconds or an unexpected one. A rule that throws is a warning that names it, and the other rules still report.

A page that stops its own main thread (a loop that never ends) cannot answer any read. Every read of the page that a page pass makes (the list of links, the picture of a finding, the size of the page) is given 20 seconds. A check's `collect` and `evaluate` may be long on purpose (`broken-links` probes links), so when one is still running after 20 seconds the pass asks the page for a trivial read, and only a page that does not answer that within 20 seconds is stalled. When a page stalls, the pass closes it and writes one warning, `the page did not answer a read within 20 s (…); it was closed and its other reads were skipped`. Checks that read nothing from the page still report. So do `perf` and `security`: they are advisory, say in their warnings what they could not read, and report from the request log and the responses they hold, so a stall never makes either of them `incomplete` (D292; a plugin says so with `needsPage: false`). So is `layout`, which is advisory too: what it could not read is its warning, and the page's `capped` lists it. Every other check that could not finish its read (the one that stalled, and each that read the page after it: `overflow`, `a11y`, `broken-links` and `vitals`) is listed in the page pass's `incomplete`, as a check that threw is, so the page is not shown as clean: no finding of that check is reported for it, the run exits 3 when nothing gates (1 when something does), JUnit writes the check's testcase at that width as an `<error type="incomplete">`, and the stall warning comes first among the pass warnings in `report.json`, in the Warnings table of `summary.md` and in the Warnings panel of `report.html`; it is also printed as a warning line, not at `--verbose` only. The result does not depend on which timer fires first: a check that gives up on its own (axe after 15 s) is incomplete in the same way as one that waits for the stall bound. A page that only stalls on the list of links, the size of the page or the picture of a finding leaves every check complete, so it keeps exit 0. The one exception is the start page of a `crawl`: without its links no other page is found, so the run is incomplete ([cli.md](cli.md#crawl)). A page that is closed or that navigates answers a read with an error at once and is not a stall: a check that cannot finish because the page was closed is incomplete, with its own warning. A page that makes every read that returns an object or an array wait for ever (it gives `Object.prototype` a `then` method) is stalled too: the read that asks whether the page answers returns an array. A check that is still running after 30 times the read bound (10 minutes) while the page answers is stopped and counted incomplete, and all the checks of one page pass together are waited for 45 times the read bound (15 minutes). The screenshot, the page text and the pictures of findings are skipped, a trace that cannot be saved within the bound is dropped with a warning, and the run goes on to the next page. The flows of a spec are a separate pass: they run only the checks that read nothing from the page, and this bound is not applied to their steps.

### Not recognised

A secret written in one of these forms is not masked and not reported:

- a private key split over joined script strings, over one element per line (as a code highlighter writes it), in a JSON array of lines, quoted with `> `, spaced out, base64-encoded, with a header line other than `Proc-Type` and `DEK-Info`, or whose line breaks are percent-encoded twice;
- a PGP private key block;
- a JWT with its dots written as `\u002e` or `&#46;`, wrapped over lines, split across strings, with an empty signature, or with its dots percent-encoded 4 times or more (a whole JWT with them encoded 1 to 3 times is masked; one that a library cut short with `...` or `…` and whose dots are percent-encoded, even once (`%2E`), is printed);
- a Slack token with its dashes written as `\u002d`; a GitHub token with a letter written as an escape (`\u0067` for `g`) or its `_` written as `&#95;`; a `ghs_` token over 255 characters; a JWT that starts inside a `ghs_` token (when enough characters stand before it for the token to be one, the token is masked up to the JWT's first dot and the rest of the JWT is printed; when not, all of it is printed); a Slack `xapp-` app token, a kind that is not covered;
- the password of a URL (user info) when it holds a `'`; when it is written raw with a `/`, `?` or `#` in it (`https://ci:pa/ss@host`, which is not a valid URL: percent-encoded, `pa%2Fss`, it is hidden; D302, P26); when the URL is percent-encoded outside a parameter value (`https%3A%2F%2Fuser%3Apw%40host`; as the value of a parameter it is masked); or when its slashes are escaped (`https:\/\/user:pw@host`, as the `json_encode` of PHP writes them);
- a secret that is base64-encoded in the page or in a console message. A secret that is percent-encoded in them is masked in what is printed, but `secret-in-page` does not report it;
- a cut token with more characters between its prefix and the cut than its longest length (a token with other characters stuck to it before the cut);
- a shape right after a character of its own alphabet: such a character before it ends the run of a longer word, so `x_ghp_…`, `Bearer-eyJ…`, `tokenghp_…`, `k-AIza…`, `t-xoxb-…` and `9AKIA…` are read as part of one word and printed. The alphabets are `A-Z0-9` for an AWS key id, `A-Za-z0-9_` for a GitHub token and a Stripe key, `A-Za-z0-9-` for a Slack token and `A-Za-z0-9_-` for a Google key and a JWT. An AWS key id, a GitHub token and a Google key are not recognised either when such a character follows them: `ghp_…_old`, and a Google key followed by `-`, `_` or a letter.

A secret with no known shape is recognised only by its name, as a parameter or as the user info of a URL. One written as JSON or as a header line (`Authorization: Bearer …`) is not recognised, and a token in the path of a URL is shortened only in the messages of `security` findings, not where another check or the request log quotes the URL.

Suppress for one route with `checks.security.ignore` in its spec: `<rule>` or `<rule> <subject glob>`, for example `secret-in-page google-api-key` ([specs.md](specs.md#securityignore-rule-ids)). Switch the whole check, or one rule, off for every page with `checks.security` in the config ([config.md](config.md#checks)). With `--dev-server` the check does not ask for a CSP or HSTS; `details.devServer` says so.

## Known limitations

- `security` sees page passes only: the cookies and responses of a sign-in flow are not read.
- `mixed-content`, the `Secure` half of `cookie-flags` and `strict-transport-security` fire on `https` only, so a run against `http://localhost` cannot report them.
- A key that is public by design (a Google browser key, a Firebase web config) still fires `secret-in-page`, at `medium`; suppress it in the spec. The report asks you to check that a Google key is restricted, and does not count it as a leaked secret.
- `secret-in-page` scans the loaded DOM, not the bytes the server sent: a shadow root is not scanned, only the first 2 MB of HTML and the first 500 console messages are (20,000 characters of each, 2 MB in all).
- The forms of a secret that are neither masked nor reported are listed under [Not recognised](#not-recognised).
- WebSocket URLs (`ws:`, `wss:`) are not read by `secret-in-url` or `mixed-content`.
- Chromium asks over `https` for an `http:` image, audio or video by itself; `mixed-content` reports the URL in the page all the same.
- A server that echoes the request's origin back with credentials is not reported by `open-cors`: a passive reader cannot tell it from an allow list.
- A baseline entry for `cookie-flags` is per cookie name, so it also covers a flag the cookie loses later.
- A broken image preloaded by a `<Link>` prefetch can be reported on the linking route (D96, under failed-requests).
- Overflow is horizontal only (D21).
- A crawl never clicks, types or submits (D26), so a bug that only a click triggers needs a spec flow (`run` runs flows; see [ai.md](ai.md)).
- Fingerprints ignore the viewport (D18): a known finding that spreads to a new viewport is not new.
- Caps: 5000 elements per page for overflow and for layout, 10 layout findings of each rule per page, 10 known (baseline or suppressed) elements per rule per route for a11y, with no cap on new ones, 20 pictures of findings per page pass, layout findings first, from at most 40 tries, and none started after 60 seconds.
- Only Chromium is used.
