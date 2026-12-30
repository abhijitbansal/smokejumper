# Page specs

A spec is a Markdown file for one route, or one entry of a `.yaml` file that holds many. Its YAML keys (the frontmatter of a `.md` file, the entry of a `.yaml` file) say what to load and which findings are expected; its Markdown body, or the entry's `notes`, is notes for reviewers. Specs live in git, so every change to them, suppressions included, goes through review.

## Files

- Specs live in the config's `specsDir`, `smokejumper/specs/` by default, relative to the directory that holds the config.
- Only `.md`, `.yaml` and `.yml` files directly in that folder are read, in file-name order; the entries of a YAML file keep their order in the file. Subfolders are not read. A link to an ordinary file is followed. A pipe or another special file, and a file over 5 MiB, is not read and is a spec error that names it: `smokejumper/specs/x.md: is not a regular file, so it was not read`. No more than the limit is ever read, also from a file that grows while it is read. When the file is `specs.yaml`, the file that `plan` writes, then `plan`, `plan --ingest` and `spec accept` stop with exit 2 before they visit a page, ask a model or write anything.
- The id of a `.md` spec is the file name without `.md`: `checkout.md` has the id `checkout`. The id of a YAML entry is its key (see [Compact file](#compact-file)). `--spec` matches ids or files (the path of a YAML file selects every entry in it), the impact map lists ids in `affected`, and `report.json` records them in `pages[].specId`.
- An id defined twice, in any files of either kind, stops every command that reads specs with exit 2: `spec id "about" is defined twice: smokejumper/specs/about.md and smokejumper/specs/specs.yaml:4; rename one of them`. A location is the file, plus `:<line>` of the id key for a YAML entry.
- Any file name works for a `.md` spec. The convention, which a generated `.md` draft follows, derives it from the route: `/` is `index.md`, `/products/[id]` is `products-id.md`, and route groups such as `(shop)` are dropped. A generated draft without flows is an entry of `specs.yaml` instead: see [Where drafts are written](#where-drafts-are-written).
- A spec starts with a `---` line, then the YAML frontmatter, then a closing `---` line, then an optional Markdown body. A byte order mark and CRLF line endings are accepted.

## Frontmatter keys

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `route` | string | required | Starts with `/`. Dynamic segments use Next.js syntax: `[id]`, `[...slug]`, `[[...slug]]`. |
| `url` | string | the `route` | Starts with `/`: the path and query to load. Required when `route` has a dynamic segment. |
| `purpose` | string | required | Not empty. What the page is for. |
| `summary` | string | none | 1 to 1000 characters. What the page shows and does (see [`summary`](#summary)). |
| `criticality` | `high`, `normal` or `low` | none; a reader takes it as `normal` | How much a break on this route matters (see [`criticality`](#criticality)). |
| `tags` | list of strings | none | At most 10, each lowercase letters, digits and `-` (1 to 32 characters, starting with a letter or digit), none twice (see [`tags`](#tags)). |
| `auth` | string | none | A key of the config's `auth`. |
| `redirectsTo` | a path, a route pattern, or a map from a sign-in to one of these | none | Where the page should redirect. See [`redirectsTo`](#redirectsto). |
| `viewports` | list of integers | the widths of the config's `viewports` (by default 375, 768, 1536 and 1728) | At least one; each from 200 to 4000. |
| `colorSchemes` | list of `light` and `dark` | the config's `colorSchemes` (by default `[light]`) | At least one, without repeats. See [`colorSchemes`](#colorschemes). |
| `sources` | list of strings | `[]` | Globs relative to the config's directory; hints for the impact map. |
| `flows` | list of flows | `[]` | Each `{ id, steps, expect }`. Run by `run` after the page passes. |
| `invariants` | list of strings | `[]` | Not empty. Judged by the advisory judge after the flows (never gates). |
| `review` | a text or a list of texts | none | Your own wishes for the AI review and the judge of this page, at most 10 of at most 300 characters (see [`review`](#review)). Never gates. |
| `checks` | mapping | `{}` | Per-route suppressions (below). |
| `budgets` | mapping | none | Per-route performance limits: `lcpMs`, `cls`, `transferKb`, `requests` (see [`budgets`](#budgets)). |
| `status` | `draft` or `approved` | `draft` | Only approved specs gate. |
| `reviewed` | mapping | none | `{ at, model, harness }`: the day an AI refresh last changed the spec (see [`reviewed`](#reviewed)). Written by the CLI, not by hand. |

Keys are written in the order of this table. A spec without `summary`, `criticality`, `tags` and `reviewed` reads and is written exactly as before; none of the four has a default, so none is filled in.

### `route`

The route names the page everywhere: on its findings and page results in the report (at every viewport), in the impact map, and for crawled pages. `[id]` matches one path segment, `[...slug]` one or more, and `[[...slug]]` zero or more. Route groups such as `(shop)` are ignored, and so are the query and the hash, except a hash that starts with `#/` or `#!/`: it names a page, and only a spec whose `route` holds it covers that page. A crawled page takes the route of the spec whose `route` equals its path, else of the first spec whose pattern matches it, else its own path.

### `url`

The page that is loaded, as a path plus an optional query, for example `/checkout?cart=fixture-3-items` for fixture data. It is relative to the path of `baseURL`: with `baseURL: https://example.com/shop`, `url: /checkout` loads `https://example.com/shop/checkout` (and with a root `baseURL` it loads `/checkout`). It must start with a single `/`: `//host`, backslashes and control characters are rejected, so a url can never leave the base origin. Findings still carry the `route`.

### `summary`

A few sentences on what the page shows and does, for a person who has not seen it: longer than `purpose` and meant to be read in the report. It is free text, 1 to 1000 characters (an empty one is an error). A person or an AI refresh writes it. No check reads it; it goes to the report's per-route facts, with a token or key in it redacted.

### `criticality`

How much a break on this route matters to the business: `high`, `normal` or `low`. It has no default: a spec without it is read as `normal` by whoever reads it, and the parser does not write `normal` into the spec (so a spec that never named a level stays byte-for-byte what it was). Any other word is an error: `criticality: must be one of high, normal, low`. A person or an AI refresh writes it; no check reads it.

### `tags`

Free labels to group routes in the report, for example `[checkout, payments]`. At most 10; each tag is lowercase letters, digits and `-`, 1 to 32 characters, starting with a letter or digit (`/^[a-z0-9][a-z0-9-]{0,31}$/`); no tag twice. The error names the tag and the rule: `tags.0: a tag is lowercase letters, digits and "-", ...`, `tags.1: tag "a" is listed twice`, `tags: at most 10 tags`. A person or an AI refresh writes them; no check reads them. `--tag` selects specs by them (D334): `smokejumper run --tag checkout` runs the specs that carry `checkout`, `smokejumper review --tag checkout` packs only their routes, and `smokejumper plan --refresh --tag checkout` refreshes only them. Several `--tag` are a union, a tag that no spec carries is an error that lists the tags in use, and `--spec` with `--tag` is an intersection ([cli.md](cli.md#run)).

### `reviewed`

A stamp the CLI writes when an AI refresh changes a spec: `reviewed: { at: 2026-12-19, model: claude-haiku-5-5, harness: claude-code }`. The keys are `at` (required), `model` (at most 200 characters) and `harness` (at most 100 characters); any other key is an error, so is a model or harness over its limit. A model never writes it: the CLI does, from the answer it accepted.

`at` is a calendar date, `YYYY-MM-DD` in UTC, and it is the day of the pages an AI refresh read when it last **changed** this spec. A review that looked at the spec and changed nothing leaves the date as it is, so an old date means "no refresh changed this spec since", never "nobody checked it". The report says the same. A date that does not exist (`2026-02-30`) is an error: `reviewed.at: not a date: write the day as YYYY-MM-DD`. Write it unquoted or quoted: it is read as text either way.

### `auth`

The name of a sign-in state from the config's `auth` (see [config.md](config.md#auth-sign-in-states)). The spec's page passes, and the link checks made from its page, use that session. `run` stops with exit 2 when the name is not a key of `auth`, and lists the names that are.

### `redirectsTo`

Where the page should send the visitor. Write it when a redirect is what the app should do: a signed-out visitor of `/account` is sent to `/login`, a signed-in visitor of `/login` is sent to `/home`, an old address moved.

```yaml
redirectsTo: /home                 # a path
redirectsTo: /orders/[id]          # a route pattern, matched as routes are matched everywhere else
redirectsTo:                       # one destination for each sign-in; `none` is signed out
  none: /login
  admin: /admin
```

- A value starts with `/` and holds no query: the query and a trailing slash of the landing address are not compared. The destination is on the page's own origin.
- A key of a map is a key of the config's `auth`, or `none`. The sign-in of a page is its `auth`; in a `crawl` of a spec with no `auth` it is the sign-in of the crawl; with neither it is `none`. A sign-in that the map does not name expects no redirect. `run` stops with exit 2 on a name that is not in `config.auth`, and `crawl` warns.
- **The page lands there:** the route is reported as `redirects as expected` with its destination, and passes. Nothing on it is checked: it is not counted as a checked page, no check measures it, it has no screenshot, and a `crawl` goes on to read the destination. The flows of the spec still run, where the redirect led. When the destination answers 400 or higher, the page is checked as any other page.
- **The page lands elsewhere, or does not redirect:** a finding that names what was expected and where the page landed. It gates when the spec is approved. A landing on a login page or on another site that the spec does not expect is the same failure as without the key.

A spec without the key is not failed for a redirect to another path of its own origin while signed out; the report names the redirect and the checks run where it landed.

### `viewports`

Widths in CSS pixels only; a spec takes no screen names. The height of a width comes from the screen of that width in the config's [`viewports`](config.md#viewports), so a spec that lists `1600` next to a config screen `{ name: 'wall', width: 1600, height: 1200 }` is loaded at 1600 x 1200. With no such screen it is the built-in screen of that width, else 812 px high below 768 and 900 px high from 768 up. Below 768 the page is emulated as a phone (mobile viewport, touch).

### `colorSchemes`

`colorSchemes: [light, dark]` checks the page in both colour schemes, `[dark]` in dark alone; without the key the config's [`colorSchemes`](config.md#colorschemes) decides, which is `[light]` by default. Beside `light`, the dark passes run at the narrowest and the widest viewport of the page only. The page is loaded with the browser's `prefers-color-scheme` set, so a site that switches its theme only by a class or `localStorage` is not reached. See [checks.md](checks.md#dark-mode).

### `sources`

Globs that select this spec when a changed file matches one, in addition to what the import graph finds. They are matched against paths relative to the config's directory, dot files included, and parentheses and brackets also match literally, so `app/(shop)/checkout/**` works as written. An entry that starts with `!` takes back what the entries before it matched: with `[lib/**, "!lib/format.ts"]`, `lib/format.ts` does not match. Quote it, because YAML reads a bare `!` as a tag. A list of only such entries matches nothing. `!(a|b)` stays a pattern, so write an exception for a route group at the start of a path as `"!\\(shop)/**"`. With the generic adapter, `sources` is the only way a code change selects a spec without escalating to all of them. See [impact.md](impact.md).

### `flows` and `invariants`

A flow is `{ id, steps, expect }`: `id` is lowercase letters, digits and `-`, starting with a letter or digit (`/^[a-z0-9][a-z0-9-]*$/`), and unique within the spec; `steps` is a list of at least one plain-English step; `expect` is an optional plain-English outcome. Invariants are plain-English statements about the page. Both are parsed and validated, so a malformed flow fails the spec. `run` runs the flows (a failed flow of an approved spec gates) and judges the invariants (advisory, never gates); `crawl` does neither. With no model key, `run` does not judge them but saves the page for your coding agent's model to judge ([review.md](review.md#judging-invariants-with-your-agent-no-api-key)). Running flows and the advisory judge: see [ai.md](ai.md).

**When a name stands several times, say which you mean.** End a `Click` step with `(nth 2)` to click the second element of that name in page order, 1 being the first: `Click "Start" (nth 2)`. A `Fill`, `Select`, `Check` or `Uncheck` step takes the same ending for a field that has the same name as another: `Fill "Date" with "2027-01-02" (nth 2)`. The number is a whole number from 1 to 9999: any other number or a sign after `nth` fails the spec, and brackets with other words, such as `(nth degree)`, are part of the step. `expect` takes no `(nth N)`, and a spec that writes one there fails too. Without it a step takes none of several elements of one name (several plain links to one address count as one), and the run says what to write.

**Each flow starts clean.** The flows of a spec run one after another. Before every flow after the first, the browser is put back to what a new one holds: cookies, local storage, session storage and IndexedDB are cleared, and a spec with `auth` gets its saved sign-in back. A flow cannot rely on what an earlier one left, so keep the steps that belong together, such as adding to a cart and paying for it, in one flow. What your server keeps for a signed-in account stays.

**What a second attempt and the judged page start from.** A failed flow that is tried again starts as its first attempt did. For the first flow of a spec that is what the page left while it loaded: cookies, local storage and IndexedDB are put back to what they held before that flow, and session storage is cleared. A later flow is cleared again as before its first attempt. Before the page is loaded again for its invariants, the browser is put back to what the first flow started from. A spec with `auth` is not reset for a second attempt or for its invariants, so that a sign-in whose token changes at each use is not lost: both see what the attempt or the last flow left. When a reset does not end within 20 seconds, no more flows of the spec are run and its page is not judged: the report says so.

**What a flow should leave behind is its `expect`, not an invariant.** Write "after adding to the cart the badge shows 1" as the `expect` of the flow that adds to the cart, for example `shows "Cart 1"`. A failed `expect` of an approved spec gates, and in a rule form (`shows "text"`, `URL contains /path`) it needs no model. An invariant is for what the page holds as it is: the judge of a coding agent sees it as a visitor first gets it, so it answers `unsure` about a flow's result ([review.md](review.md#judging-invariants-with-your-agent-no-api-key)).

**Quote any value that contains ` #`.** YAML starts a comment at a space followed by `#`, so `expect: shows "Order #"` is cut to `shows "Order`. Write `expect: 'shows "Order #"'` (single quotes around the whole value).

### `review`

Your own wishes for this page, in plain words, as one text or a list:

```yaml
review:
  - Prices always show the currency
  - Never address the reader informally
```

The AI review reads them beside the config's [`review.instructions`](config.md#review), which hold for every page, and the judge reads them when it judges this spec. A finding that rests on one names it, and the report shows your words beside it. An instruction that holds is listed as checked, and one that could not be judged says so. It never fails a run. A model reads these words, so write no secret in them. A refresh never changes this key. Without an AI review or a model, they are not used. More: [review.md](review.md#your-own-instructions).

### `budgets`

Limits for one route. Each key is optional, and a key you leave out is not checked:

```yaml
budgets: { lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 }
```

| Key | Unit | Rule | Finding rule id |
| --- | --- | --- | --- |
| `lcpMs` | milliseconds | a number above 0; the Largest Contentful Paint, rounded to a whole millisecond | `budget-lcp` |
| `cls` | score | a number of 0 or more; the Cumulative Layout Shift | `budget-cls` |
| `transferKb` | KB (1 KB is 1,024 bytes) | a number above 0; the bytes the page transferred, of every request in its log | `budget-transfer` |
| `requests` | count | an integer of 1 or more; the number of requests in the page's log | `budget-requests` |

"Over" means strictly greater: a page at exactly its budget passes. A page over a budget gets a `perf` finding of severity `medium` (`details.ruleId` is the rule id above, `details.actual` the measured value and `details.threshold` the budget in the unit of `details.unit`). It does not gate: it appears in the report and the review like any `medium` finding, and fails a run only when the config sets [`perf.gateBudgets: true`](config.md#perf), the spec is `approved`, and the run is not `--dev-server`. A budget is checked at every viewport of the page. When the page reports no Largest Contentful Paint (a page with no text or image to paint), the `lcpMs` budget is not checked and the run gets the warning `perf: no LCP was measured, so the lcpMs budget was not checked`. An unknown key is an error at the line of the key: `unknown key "lcp" in budgets; accepted keys: lcpMs, cls, transferKb, requests`; an out-of-range value is `budgets.requests: <reason>`. A finding that the budget raised points at the budget's own line (`evidence.specLine`). Suppress one with `checks.perf.ignore` and the rule id (`budget-requests`). Budgets work the same in a YAML spec file. They are read by the `perf` check, which is one of the default checks and always runs ([checks.md](checks.md#perf)); a budget finding gates only as the paragraph above says (`perf.gateBudgets`, an `approved` spec, not `--dev-server`).

### `status`

`draft` (the default) or `approved`; see [Draft and approved](#draft-and-approved).

### The body

The Markdown after the closing `---` is notes for reviewers. In a YAML entry, the `notes` key (a string) is the body. The advisory judge also reads it, as context for the invariants (see [ai.md](ai.md)). The code checks do not read it.

## Validation and errors

Every command that reads specs parses all of them first.

- `run`, `baseline` and `impact` stop with exit 2 and list every invalid file.
- `crawl` and `baseline --crawl` skip an invalid spec with a warning (`warning: ignoring spec: ...`) and carry on without it.
- `plan` warns for an invalid spec (`warning: this spec is invalid and still occupies its file name: ...`), treats its file name as taken and carries on.

Each error names the file (relative to the config's directory) and the line of the offending key:

```text
error: 1 spec file(s) are invalid:
  smokejumper/specs/products.md:3: unknown key "purpos" in the spec frontmatter; accepted keys: route, url, purpose, summary, criticality, tags, auth, redirectsTo, viewports, colorSchemes, sources, flows, invariants, review, checks, budgets, status, reviewed
```

- Unknown keys are errors at every level (the frontmatter, a flow, `checks`, one check, a suppression, `budgets`, `reviewed`), and the message lists the accepted keys at that level.
- A missing required key: `missing required key "purpose"`. In an entry of a YAML file the message names the spec and points at the line of its id (`smokejumper/specs/specs.yaml:4: missing required key "purpose" in spec "b"`).
- A wrong type or value names the key path: `viewports.0: Too small: expected number to be >=200`, `status: Invalid option: expected one of "draft"|"approved"`.
- A dynamic route without `url`: `route "/products/[id]" is dynamic: add a "url" key with a concrete path to visit`.
- A repeated flow id: `duplicate flow id "a"`.
- YAML errors, duplicate keys included: `invalid YAML: Map keys must be unique`.
- A file that does not start with `---`, or whose frontmatter is not closed, is an error on line 1.
- A YAML spec file with a problem in the file as a whole (bad YAML, several `---` documents, a root that is not a mapping) is one error and none of its entries load. A problem in one entry is an error for that entry only; the file's other entries still load, though `run`, `baseline` and `impact` stop for the error as they do for any invalid spec.

A suppression with no reason is valid, but `run`, `baseline` and `impact` print a warning naming its line:

```text
warning: smokejumper/specs/checkout.md:21: suppression ".order-summary-table" in checks.overflow.ignore has no reason; use { pattern, reason }
```

## Compact file

A `.yaml` or `.yml` file directly in `specsDir` is a mapping of spec id to spec, so a site of many small pages needs one file, not one per route. Each entry takes the keys of the frontmatter table above, with the same rules, and one more, `notes`.

```yaml
# smokejumper/specs/specs.yaml
about:
  route: /about
  purpose: Tell visitors who runs the shop.
  status: approved
products-id:
  route: /products/[id]
  url: /products/1
  purpose: Show one product with price and add-to-cart.
  notes: Check that the price matches the catalogue.
```

- **Ids.** The id is the key as written, so `404:` and `01:` stay `404` and `01`. A YAML id matches `/^[a-z0-9][a-z0-9-]*$/` (it is also a file name in the action cache): `spec id "About_Us" must match /^[a-z0-9][a-z0-9-]*$/`. The rule applies to YAML ids only; a `.md` id is still any file name. A bad id is an error for that entry, and the other entries load.
- **`notes`** is a string and is the spec's body, as the Markdown after `---` is for a `.md` spec. `notes` in `.md` frontmatter is still an unknown key.
- **Errors** name the line of the key in the YAML file: `smokejumper/specs/specs.yaml:3: unknown key "purpos" in spec "about"; accepted keys: route, url, purpose, summary, criticality, tags, auth, redirectsTo, viewports, colorSchemes, sources, flows, invariants, review, checks, budgets, status, reviewed, notes`. An entry that is not a mapping: `spec "about" must be a mapping with at least route and purpose; accepted keys: ...`. A file that is not one YAML document: `a specs file must be one YAML document`; one that is not a mapping: `a specs file must be a mapping of spec id to spec`.
- **Duplicates.** An id written twice in one file is the same error as an id defined in two files, naming both lines (`smokejumper/specs/specs.yaml:1 and smokejumper/specs/specs.yaml:4`); two entries that target the same page name their lines too.
- **Evidence.** A finding's `evidence.specFile` is the YAML file and `evidence.specLine` the line of its suppression, else of the entry's `route`.

## Where drafts are written

`smokejumper plan` and `smokejumper plan --ingest` write each draft with `status: draft`, in one of two forms. No draft has a flow, on either path: the flows a model drafted are a proposal (below).

- By default a draft is an entry of `<specsDir>/specs.yaml`, added at the end of the file. The note that says who drafted it is the entry's `notes`.
- `--format md` writes every draft as its own file, `<specsDir>/<id>.md`; `--format yaml` is the default.

The id is the route as a slug: `/` is `index`, `/products/[id]` is `products-id`, and route groups such as `(shop)` are dropped. `plan` drafts no page whose path holds a credential or an email address that it recognises (`;jsessionid=...`, `/reset/<uuid>`: [what is recognised](cli.md#what-is-masked-by-its-shape)). A `.md` draft and a YAML draft share one id space with every spec already in the folder (the stem of each `.md` file and the keys of each YAML file): a taken id gets `-2`, then `-3`. Nothing already there is changed, and a second `plan` of the same page adds a second entry only under a new id. The one exception: ingest a corrected answer again for the same pack, and `plan --ingest` rewrites a draft it wrote before, when that draft is still `status: draft`, has no flow and nobody has edited it ([cli.md](cli.md#plan)).

Adding to a hand-written `specs.yaml` keeps every comment, the order of the entries and the meaning of every entry. The file is rewritten with the YAML library's formatter, so on the first append a hand-formatted file gets 2-space indentation and LF line endings, and a long line is not folded. A hand-written id that YAML would read as a number (`404:`, `01:`) is kept as written.

The write is a temp file, a check, then a rename: `plan` reads `specs.yaml`, writes the new text to a hidden temp file in the same folder (`.specs.yaml.<pid>.<uuid>.tmp`, which the loader never reads), reads `specs.yaml` again and renames the temp file over it only if it is unchanged since the first read. When it changed (an editor or another run wrote to it in between), nothing is written and the command exits 2 with `<file> changed while ... nothing was written. Run the command again.` (the file is named, and the message says it changed while it was being written) The few milliseconds between the check and the rename are not covered, and a lock file is not used because a crash would leave it behind. If `specs.yaml` is not a mapping of spec id to spec, the command exits 2 with `a specs file must be a mapping of spec id to spec` and writes no draft at all, not even a `.md` one: the YAML write is done first.

Every draft is written with the legend and the `# from:` marks (see [Comments in a spec file](#comments-in-a-spec-file)). `route`, `url`, `sources` and `status` are marked `# from: plan`. When a model wrote the draft, `purpose`, `invariants`, `summary`, `criticality` and `tags` it gave are marked `# from: ai (<harness or model>, <day>)`; the `purpose` of a draft written without a model is marked `# from: plan skeleton`. A `specs.yaml` of 0.2 gets the legend at the first append and its old entries get no mark, so their fields stay yours; `smokejumper init` writes a `specs.yaml` that holds only the legend, and the first draft is added under it. A mark and the legend are comments, so a draft parses to the same spec with or without them.

**The flows of a first draft are a proposal, on every path (D368, D372).** A draft spec runs like any other (below), and a flow is a step that a later run performs; page text could steer a model to a harmful one, the tool's own planner model included. So `plan --ingest`, `plan` with a model key and `run --changed` write the draft without its flows, and put them into `spec-proposals.json` of the run folder (for `plan --ingest`, `<run>/plan/` holds the answer and `<run>` the proposals; for `plan` it is the run folder of its model log; for `run --changed` the run itself, where `spec accept` applies a proposal once the draft of `<run>/drafts/` is copied into the specs folder under its name), one proposal per draft, `why: flows`. Nothing runs them until you say yes: `smokejumper spec proposals` shows each one, and `smokejumper spec accept` writes a flow into the draft after your yes. A second answer for the same pack adds to the file; one by another drafter is refused while the first answer's proposals are in it. The draft gets `purpose`, `invariants`, `summary`, `criticality` and `tags`, and the marks of those.

A draft of `plan --pack` may also carry `summary` (what the page shows and does, up to 1000 characters), `criticality` (`high`, `normal` or `low`) and `tags` (up to 10 labels), each only when the agent could say it. They are written into the draft under the same limits as the same keys of an update. A draft that has at least one of the three is stamped `reviewed` with the UTC day of the pack and the drafter, as a refresh does. A draft of `plan` with a model key has `purpose` and `invariants` only (its flows are a proposal): it gets the other three from the first review that refreshes it.

`run --changed` is different: its drafts of new routes stay in `<run dir>/drafts/` and are never written to the specs folder (D131). They have the legend and the marks too, because a user copies one into the specs folder, and no flow: the flows the model drafted are a proposal in `spec-proposals.json` of the run (above).

## Draft and approved

A spec without `status`, or with `status: draft`, runs like any other and its findings are reported, but none of them gates, so a draft never fails CI. This applies in `run` and to crawled pages that match the spec. Because that is quiet, a run that includes drafts adds one warning to `report.warnings` (shown by `--verbose`, in `report.json` and in the PR comment's Warnings table): `N of M specs are status: draft, so their findings do not gate; set status: approved on the ones that should`. A `run` counts the specs it runs; a `crawl` counts the specs that cover a page it visited. When a run passes only because its specs are drafts, the Overview of `report.html` says so and counts the findings that would fail an approved spec, failed journeys of drafts are said in the verdict sentence there and in `summary.md` (`summary.draftFailures` in `report.json`), and `junit.xml` lists a failed flow of a draft as `skipped` with the reason, never as a pass. Neither changes the exit code. Set `status: approved` in a pull request once the spec and its suppressions are right; from then on its new findings gate.

## Comments in a spec file

Every spec file the tool writes or refreshes carries a legend, a block of comment lines at the top that says what each key is for, and a short `# from:` mark on each field a tool filled. Both are comments: no check reads them, and they change no value of the spec. The legend is the first lines of a compact file (then one empty line) and the first lines inside the front matter of a `.md` spec, the same text in both kinds of file. Its first line starts `# --- smokejumper legend:` and says the block is rewritten and your other comments are kept; its last line starts `# --- end of the` and closes it. Between the two lines it reads:

```yaml
# `# from: ai` and `# from: plan` mark a value a tool wrote: a refresh may change it in a draft.
# `# from: you`, or no mark, marks a value of yours: a refresh proposes a change and never makes it.
# route: the page's path. Filled by plan. A refresh never changes it.
# url: the path and query to load. Filled by plan. A refresh never changes it.
# purpose: what the page is for. Filled by plan or the AI review. A refresh may change it.
# summary: what the page shows and does. Filled by plan or the AI review. A refresh may change it.
# criticality: high, normal or low. Filled by plan or the AI review. A refresh may change it.
# tags: labels that group routes. Filled by plan or the AI review. A refresh may change them.
# auth: a key of the config's auth: the sign-in this page needs. Yours; no refresh changes it.
# redirectsTo: where this page should send the visitor. Yours; no refresh changes it.
# viewports: widths to test, when not the config default. Yours; no refresh changes it.
# colorSchemes: light, dark or both, when not the config default. Yours; no refresh changes it.
# sources: code globs for the impact map. Filled by plan. A refresh never changes it.
# flows: steps run on the page. Filled by plan or the AI review. A refresh only proposes a change.
# invariants: facts the judge checks. Filled by plan or the AI review. A refresh may change them.
# review: your own wishes for the AI review and the judge. Yours; no refresh changes it.
# checks: suppressions of findings for this page. Yours; no refresh changes it.
# budgets: performance limits for this page. Yours; no refresh changes it.
# status: draft or approved; only approved specs gate. Filled by plan. A refresh never changes it.
# reviewed: written by the CLI when an AI refresh changed the spec. Do not edit.
# notes: yours (a compact entry), or the text under the front matter. No refresh changes it.
```

**The block from the first marker line to the last is rewritten** each time the tool writes the file, so a line you change there is lost at the next write; put your own words anywhere else. The legend is found by the two marker lines, as text: the first line of the file that is not empty must be the begin line (in a `.md` spec, the first such line inside the front matter), and the end line is the first later one, with only `#` lines between. A begin line with no end line is not a legend, so the current one is added above it and no line is removed. Your comments above the first key stay where they are, under the legend.

### The marks

A mark is the comment on the field's value, because that is where the YAML library keeps a comment:

```yaml
home:
  route: / # from: plan
  purpose: Home page with the grid # the landing page # from: ai (claude-code, 2026-12-19)
  tags: [ shop ] # from: plan skeleton
  invariants:
    # from: you
    - The grid shows products
```

| Mark | Meaning |
| --- | --- |
| `# from: ai (claude-code, 2026-12-19)` | the AI review wrote the value; the text in brackets (the harness or model and the day) is for a reader and is cut to one line of 80 characters, with `#`, `(`, `)` and control characters turned into spaces |
| `# from: plan` | `plan` wrote the value from the code or the pages |
| `# from: plan skeleton` | `plan` wrote the value from its skeleton, with no AI |
| `# from: you` | the value is yours; a detail may say how it became yours (`# from: you (accepted an AI proposal, 2026-12-19)`) |

A one-line value (text, number, `[ a, b ]`, `{}`) keeps the mark on its own line. A block list or block map keeps it as the first line under the key, also when a person typed it on the key's line. Your words and the mark share one comment: the mark is the last ` # from: ...` part of its last line, and every word before it is yours and is never changed. In a block value the mark is a whole line of its own. A `# from:` text with another word after `from:` (`# from: the old wiki`) is your comment, not a mark, and so is a mark-looking text in the comment above a key or inside a quoted value. Two marks on one value that name different sources read as `you`.

Only these keys carry a mark: `route`, `url`, `purpose`, `summary`, `criticality`, `tags`, `sources`, `flows`, `invariants`, `status`. `reviewed` is the stamp itself, and `auth`, `redirectsTo`, `viewports`, `colorSchemes`, `review`, `checks` and `budgets` are never filled by a tool, so none of them has one.

### Who owns a field

- A field marked `# from: ai`, `# from: plan` or `# from: plan skeleton` is the tool's: a refresh may change it in a draft.
- A field marked `# from: you`, or with no mark, is yours: a refresh proposes a change and never makes it. A spec written before 0.3 has no marks, so every field it already has is yours; a refresh writes in place only the keys it does not have yet.
- A key the spec does not have is nobody's.
- To keep a field as it is, write `# from: you` on it, or delete the mark. To hand it back to the review, write `# from: ai`.

## Refreshing specs

A spec describes a page, and the page changes. The AI review (D332, [review.md](review.md#spec-updates)) can bring a spec back in line with what an agent saw on the page. The loop:

1. `smokejumper review` writes a pack that offers the specs of the routes it covers. With `--tag <tag>` it covers only the routes of the specs that carry a tag, and offers only those specs.
2. The agent's answer carries a `specUpdates` list, and `smokejumper review --ingest` applies what may be applied without you and writes the rest to `spec-proposals.json` in the run folder.
3. `smokejumper spec proposals` shows each proposal as now and proposed, and `smokejumper spec accept` applies the ones you say yes to ([review.md](review.md#reading-and-accepting-a-proposal)). A proposal you do not accept is never applied.

**With your coding agent (D335).** The bundled skill runs this loop for you. Before the first run of a QA pass it tells you, in the same message as its question when it asks one and as a notice when it asks none (a public site with a person present): "The review may also refresh draft specs in place. Approved specs change only with your yes, one proposal at a time." With a question, it adds "Say 'no spec changes' and I leave the spec files alone"; answer that and it builds the pack with `smokejumper review --no-spec-refresh`, so the pack offers no spec and the CLI itself refuses an answer that carries `specUpdates`. A notice has no turn to answer in, so it offers no opt-out: it lists the changed files after the review, and `git checkout` undoes them (D356). A spec read signed in is never refreshed in place: every update of it is a proposal (D356, D357). That is a spec with `auth`, and every spec of a run that sent `http.headers`, `http.credentials` or `SMOKEJUMPER_HEADERS` (the run records it as `run.httpAccess` in `report.json`), has a `run.safety` or `run.crawlAuth` entry, or is packed or ingested by a command whose config or `SMOKEJUMPER_HEADERS` sends access, and every spec of a run in which a spec with `auth` read a page or is offered (D358: the model that writes the update of a draft holds the signed-in page too). The plan and the writer each hold the rule. One case is not seen: a run folder from before `run.httpAccess` existed, whose header only the run's own environment held, reviewed in a shell with no such variable; set the same `SMOKEJUMPER_HEADERS` for `smokejumper review` and its `--ingest` then. The pack also offers a spec only for the page it was read at (its `url`, else its `route`); with `--variants` it shows two pages of a route and offers both specs, and a spec with `auth` among them makes the whole pack a proposal, so a draft that shares a route with a spec with `auth` is never rewritten in place from that spec's page. Otherwise the review's yes covers refreshing the tool-written fields of drafts, and nothing else. After the review it tells you which spec files changed, each one an uncommitted change, and shows every proposal as `smokejumper spec proposals` prints it, with its reason. It runs `smokejumper spec accept` only for a proposal you said yes to, one at a time; no answer is a no. With no person to ask there is no review and so no refresh.

**On demand: `plan --refresh`.** The review refreshes the specs of the routes it looked at. `smokejumper plan --refresh [route...]` (D333, [cli.md](cli.md#plan)) does the same for specs that no review covered: it makes its own browser run, packs the page of each spec (every spec, or the ones that cover the routes you name; `--tag <tag>` keeps only the specs that carry a tag) and writes no spec. The agent answers with `specUpdates` and `smokejumper plan --ingest` applies them by the rules below and writes the proposals to `spec-proposals.json` in the run folder of the pack, where `smokejumper spec proposals` reads them. The skill asks its own question before it runs `plan --refresh` (one browser run; the page text and screenshots go to your agent's model; draft fields are rewritten in place), because the review's yes does not cover a browser visit of its own, as D316 says of drafting. The pages are read with the config's `http.headers`, `http.credentials` and `SMOKEJUMPER_HEADERS`, as a run reads them (they are not anonymous); when there is any, the question names the sign-in ("a header" or "basic auth"), says the page may show data of the account, and every update is a proposal, a draft included (D356). `pack.json` records it as `"access": true`, and `plan --ingest` also reads the config and `SMOKEJUMPER_HEADERS` as they are then, so run it with the same variable; a refresh pack has no run report, so a `pack.json` with its key removed, ingested with neither the config nor the variable, is not seen (D357). The `reviewed` day of an update is the day the pack was written. A spec that needs a sign-in (`auth`), whose page did not load or that is past `crawl.maxPages` is listed in the pack as not refreshable and left alone; the ingest never writes a new spec.

**What a refresh may change.** Only `purpose`, `summary`, `flows`, `invariants`, `criticality`, `tags` and the `reviewed` stamp. Every other key (`route`, `url`, `sources`, `auth`, `redirectsTo`, `viewports`, `colorSchemes`, `review`, `checks`, `budgets`, `status`, the notes and the body) is never changed, by a refresh or by an accept: an approved spec stays approved and a draft stays a draft.

**What changes in place, and what is a proposal.** A field changes in place only in a draft and only when a tool wrote it (a `# from: ai`, `# from: plan` or `# from: plan skeleton` mark, or a key the spec does not have yet). Everything else is a proposal that waits for your yes: any change to an approved spec, any change to a field that is yours (a `# from: you` mark, or a value with no mark), and any change to `flows`, in a draft too, because a flow is a step that a later run performs. Two more are proposals, never written in place (D355, D356, D357): any update of a spec that was read signed in (see above), because its text may quote the account, and an update that keeps a masked value (`sk_l…REDACTED`) beside a change, because the writer redacts every value and the mask would replace the real secret. One update is applied whole or proposed whole.

**Your comments are kept.** Every comment in the file stays, in a `specs.yaml` with other entries and in the front matter of a `.md` spec alike. A comment inside a list that is replaced stays on its item when the item stays in the new list, and moves to the lines directly above the key when the item goes; a refresh that would lose a comment is refused and writes nothing.

**The file may be written in the YAML library's form.** After a refresh or an accept the block it wrote is in the library's style, with no value changed: 2-space indentation, long lines not folded, and `[a, b]` written `[ a, b ]`. This holds for `specs.yaml` and for the front matter of a `.md` spec; the text under the front matter is not touched.

**A refreshed spec is a changed file.** It shows in `git status` and in the pull request, and the next `run --changed` selects it: a `.md` spec file in the diff selects its spec, and a `specs.yaml` selects the ids whose entries changed ([impact.md](impact.md)). Review the change as you review any edit, and commit it.

## Suppressions

`checks` holds per-route suppressions, one list per check:

| Check key | List | Entries |
| --- | --- | --- |
| `overflow` | `ignore` | CSS selectors |
| `duplicate-requests` | `allow` | request patterns |
| `console` | `ignore` | message patterns |
| `failed-requests` | `allow` | request patterns |
| `a11y` | `ignore` | axe rule ids, each optionally followed by a selector |
| `broken-links` | `ignore` | path globs |
| `perf` | `ignore` | a perf rule id, optionally followed by a path glob |
| `security` | `ignore` | a security rule id, optionally followed by a glob |
| `layout` | `ignore` | CSS selectors |
| `content` | `ignore` | CSS selectors |
| `page-basics` | `ignore` | a `page-basics` rule id |
| `outside-links` | `ignore` | globs over the host and path of an address |
| `keyboard` | `ignore` | CSS selectors |

`vitals` takes no suppressions: it records metrics and makes no finding of its own (a [`budgets`](#budgets) limit on `lcpMs` or `cls` raises a `perf` finding).

Rules for every check:

- An entry is a pattern string or `{ pattern, reason }`. Give the reason: the HTML report shows it beside the finding, and a string with no reason prints a warning.
- A suppressed finding is not dropped. It stays in the report with `status: suppressed`, carries the suppression, never gates, and its evidence points at the suppression's line (`evidence.specFile`, `evidence.specLine`).
- A finding seen at several viewports is suppressed only when an entry matched it at every one of them; otherwise it stays `new` (or `baseline`) and can gate.
- A suppression applies to its spec's route only, in `run` and to crawled pages that match the spec.
- Quote a pattern in YAML when it contains `: ` or starts with a character YAML treats specially (`*`, `[`, `{`, `&`, `!`, `'`, `"`).

### No blanket suppressions

A suppression must name a selector, request or message. These are rejected (D28):

| Check | Rejected |
| --- | --- |
| `overflow`, `layout`, `content`, `keyboard` | `*`, `html`, `body`, `:root` (any case) |
| `a11y` | the rule id `*`; `*`, `html`, `body` or `:root` as the selector after a rule id |
| `broken-links` | `*`, `**`, `/*`, `/**` |
| `outside-links` | `*`, `**`, `/*`, `/**`, `*/*`, `*/**`, `**/*`, `**/**`, and an address written with `http://` or `https://` |
| `perf` | the rule `*`; `*`, `**`, `/*` or `/**` as the glob after a rule id |
| `security` | the rule `*`; `*`, `**`, `/*` or `/**` as the glob after a rule id |
| `page-basics` | any entry that is not one of its six rule ids |
| `duplicate-requests`, `failed-requests` | a path glob of `*`, `**`, `/*` or `/**`, with any method or status |
| `console` | an empty pattern; a `/regex/` that matches the empty string, such as `/.*/` |

The error reads `"<pattern>": blanket suppressions are not allowed (D28): name a selector, request or message instead of switching a check off` (for `console`, without the pattern in front), at the entry's line. A bare a11y rule id such as `color-contrast` is allowed: it is narrow to one rule, and so is a bare perf rule id such as `heavy-page`.

### `overflow.ignore`: CSS selectors

A finding is suppressed when its element, or any ancestor of it, matches the selector (`Element.closest`). A selector the browser cannot parse matches nothing. The page-level finding on `html`, raised when the page scrolls sideways but no element can be named, cannot be suppressed. An ignored element covers itself only: when other wide elements are drawn anew beside it, so that none of them is there in both scans, the page-level finding is raised.

```yaml
checks:
  overflow:
    ignore:
      - pattern: .order-summary-table
        reason: The summary table scrolls inside its own wrapper on phones, on purpose.
```

### `layout.ignore`: CSS selectors

A finding is suppressed when the covering box (`covered`) or the block that spills (`spills`), or any ancestor of it, matches the selector. A selector the browser cannot parse matches nothing.

```yaml
checks:
  layout:
    ignore:
      - pattern: .help-button
        reason: The help button floats over the page on purpose.
```

### `content.ignore`: CSS selectors

A finding is suppressed when the element that holds the text, or the loader, or any ancestor of it, matches the selector.

```yaml
checks:
  content:
    ignore:
      - pattern: .api-examples
        reason: The examples show placeholder values on purpose.
```

### `outside-links.ignore`: address globs

A glob over the host and path of the dead address, without the scheme and the query. The finding is ignored only when every page that links to the address ignores it, by its own spec.

```yaml
checks:
  outside-links:
    ignore:
      - pattern: old.example.com/**
        reason: The old site is down on purpose until the move is done.
```

### `keyboard.ignore`: CSS selectors

A finding is suppressed when the element it names, or any ancestor of it, matches the selector. A trap is named by the first of its elements.

```yaml
checks:
  keyboard:
    ignore:
      - pattern: .map-canvas
        reason: The map is moved with the arrow keys from its own toolbar.
```

### `page-basics.ignore`: rule ids

A rule id of [`page-basics`](checks.md#page-basics) alone: a spec is one route already. An ignored `repeated-title` takes the spec's route out of the finding; with fewer than two routes left, the finding stays as suppressed.

```yaml
checks:
  page-basics:
    ignore:
      - pattern: missing-link-preview
        reason: This page is never shared.
```

### `duplicate-requests.allow` and `failed-requests.allow`: request patterns

The grammar is `[METHOD ]<path-glob>[ <status>[,<status>...]]` (D29), for example `GET /api/orders 401`.

- `METHOD` is optional and uppercase: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD` or `OPTIONS`. Without it, any method matches.
- `path-glob` starts with `/` and is a glob: `*` stays within one path segment, `**` crosses segments. It is matched against the URL's path; the query string is ignored unless the glob contains `?`, in which case it is matched against the path plus the query.
- The statuses are optional three-digit codes joined by commas with no spaces (`401` or `401,403`). With them, the request must have answered one of those codes, so the entry never matches a network failure; without them, any response or failure matches.
- For duplicate requests, the status is that of the last request in the group. For failed requests, patterns never apply to CORS findings.

```yaml
checks:
  duplicate-requests:
    allow:
      - pattern: GET /api/cart/poll
        reason: The cart polls on purpose.
  failed-requests:
    allow:
      - pattern: GET /api/orders 401
        reason: Guests are not signed in, so the orders API answers 401 on purpose.
```

`duplicate-requests` also takes one option, `crossOrigin` (boolean, default `false`). By default only requests to the page's own origin and to `apiOrigins` count as duplicates, because a third party's analytics or beacon call is not something the app can fix. `crossOrigin: true` counts requests to every origin; a request to another origin then names its host, without the scheme, in the finding's target (`GET cdn.example.com/x`), so it is a different finding from the same path on the page's own origin.

```yaml
checks:
  duplicate-requests:
    crossOrigin: true
```

A malformed pattern is an error that names it, for example `invalid request pattern "get /api 401": expected [METHOD ]<path-glob>[ <status>[,<status>...]], for example "GET /api/orders 401"` (the method was lowercase) or `the path glob must start with "/"`.

### `console.ignore`: message patterns

`/regex/flags` (flags are lowercase letters, such as `i`) is a JavaScript regular expression, which matches anywhere in the message unless you anchor it with `^` or `$`; anything else is a case-sensitive substring. A regular expression that does not compile is an error. Exceptions and unhandled rejections match on their message.

```yaml
checks:
  console:
    ignore:
      - pattern: '/^Warning: Extra attributes from the server/i'
        reason: Hydration warning caused by a browser extension in the CI image.
```

### `a11y.ignore`: axe rule ids

`rule-id` suppresses that axe-core rule for every element on the route; `rule-id <selector>` suppresses it only for elements that match the selector or sit inside an element that does. The rule id is shown in each a11y finding's message and in `details.ruleId`. An element inside a shadow root has a nested target and never matches a selector-scoped entry; use the bare rule id for it.

```yaml
checks:
  a11y:
    ignore:
      - pattern: color-contrast .promo-banner
        reason: Brand colours, accepted in design review.
```

### `broken-links.ignore`: path globs

Matched against the link's path, with and without its leading slash, dot files included.

```yaml
checks:
  broken-links:
    ignore:
      - pattern: /legacy/**
        reason: Old links redirect at the CDN, which preview deploys do not have.
```

### `perf.ignore`: audit ids

The grammar is `<rule>` or `<rule> <path glob>`, split at the first run of whitespace (D259). A rule alone suppresses that rule for the route; with a glob it suppresses only the findings whose subject path matches (a script, an image or an API request, matched against its URL path, with and without its leading slash, dot files included). `<rule>` is one of the nine audits `oversized-image`, `uncompressed-text`, `no-cache-static`, `large-js`, `heavy-page`, `slow-api`, `render-blocking`, `lazy-offscreen`, `unused-js`, one of the two time rules `slow-load` and `slow-request` ([checks.md](checks.md#slow-loads-and-slow-requests)), or one of the four budget rules `budget-lcp`, `budget-cls`, `budget-transfer`, `budget-requests`. The rule id of a perf finding is in its `details.ruleId`. Blanket entries (`*` as the rule, or `*`, `**`, `/*`, `/**` as the glob) are rejected (D28), and an unknown rule is an error that lists the accepted ones: `"big-js /a": unknown perf rule "big-js"; accepted: oversized-image, ...`.

```yaml
checks:
  perf:
    ignore:
      - pattern: large-js /vendor/**
        reason: The vendored map library is lazy-loaded behind a click.
      - pattern: heavy-page
        reason: This is the photo gallery; it is heavy on purpose.
```

### `security.ignore`: rule ids

The grammar is `<rule>` or `<rule> <glob>`, split at the first run of whitespace (D281). A rule alone suppresses that rule for the route; with a glob it suppresses only the findings whose subject matches, ignoring letter case. `<rule>` is one of the seven ids below, and the rule id of a security finding is in its `details.ruleId`, its subject in `details.subject`. Blanket entries (`*` as the rule, or `*`, `**`, `/*`, `/**` as the glob) are rejected (D28), and an unknown rule is an error that lists the accepted ones: `"missing-header": unknown security rule "missing-header"; accepted: secret-in-url, ...`.

| Rule | Subject, what the glob is matched against |
| --- | --- |
| `secret-in-url` | the host the request went to, with its port |
| `secret-in-page` | the secret kind, such as `aws-access-key-id` or `google-api-key` |
| `mixed-content` | the host of the `http:` URLs, with its port |
| `cookie-flags` | the cookie name |
| `missing-headers` | `content-security-policy`, `frame-protection`, `x-content-type-options`, `strict-transport-security` or `referrer-policy` |
| `open-cors` | `same-origin`, or the host of an `apiOrigins` response |
| `server-disclosure` | the header name, in lower case |

```yaml
checks:
  security:
    ignore:
      - pattern: secret-in-page google-api-key
        reason: The map key is public and restricted to this site.
      - pattern: cookie-flags ab_*
        reason: The experiment cookies are read by script on purpose.
```

## Examples

A minimal spec. It is a draft until `status: approved` is added:

```markdown
---
route: /about
purpose: Tell visitors who runs the shop.
---
```

The example from the product spec ([PLAN.md](PLAN.md)), which uses every key. It validates, with two caveats: the config needs an `auth.user` entry (the `init` template has one), and its three suppressions have no reason, so `run` prints three warnings. The `/ResizeObserver loop/` entry repeats a built-in console rule.

```markdown
---
route: /checkout
url: /checkout?cart=fixture-3-items
purpose: Let a signed-in user review the cart, enter shipping, and place an order.
auth: user            # named auth state from config
viewports: [375, 768, 1440]
sources:              # optional manual hints for the impact map
  - src/app/checkout/**
  - src/components/cart/**
flows:
  - id: place-order
    steps:
      - Fill shipping address with fixture data
      - Select standard shipping
      - Click Place order
    expect: Order confirmation page shows an order number
invariants:
  - Order total equals sum of line items plus shipping
  - Place order button is disabled until the form is valid
checks:
  overflow: { ignore: [".order-summary-table"] }
  duplicate-requests: { allow: ["GET /api/cart/poll"] }
  console: { ignore: ["/ResizeObserver loop/"] }
status: approved      # draft | approved; only approved specs gate CI
---

Notes for the model: the coupon field is intentionally hidden for guests.
```
