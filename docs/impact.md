# Impact map

`npx smokejumper impact --base <ref>` works out which specs a git diff affects and why. It reads the diff, walks the import graph from each changed file up to the routes it reaches, and maps routes to specs. Whenever it cannot tell what a change touches, it escalates to every spec: unsure means run everything, never nothing. It starts no browser and always exits 0 unless its input is bad.

`smokejumper run --changed --base <ref>` uses this result to run only the affected specs; the report then carries `impact`, `run.changed` and `newRoutes`.

## Output

`--json` prints:

```json
{
  "affected": ["products"],
  "reason": { "products": ["lib/x.ts", "lib/y.ts"] },
  "escalated": true,
  "escalations": [
    { "file": "lib/y.ts", "rule": "unmapped", "detail": "reaches no route and no spec's sources glob matches it" }
  ],
  "changedFiles": [
    { "path": "lib/x.ts", "status": "M" },
    { "path": "lib/y.ts", "status": "A" }
  ],
  "ignoredFiles": [],
  "newRoutes": [],
  "warnings": ["unmapped change: lib/y.ts (reaches no route and no spec's sources glob matches it); running all specs"]
}
```

| Field | Meaning |
| --- | --- |
| `affected` | Spec ids to run, sorted. Every spec when `escalated`. |
| `reason` | Spec id to the changed files that selected it. When escalated, every escalating file is listed under every spec. |
| `escalated` | True when any file escalated. |
| `escalations` | `{ file, rule, detail }` per escalating file; `rule` is `global`, `unmapped`, `deleted`, `tsconfig-unreadable`, `basepath-unknown` or `git-error` (whose `file` is empty). |
| `changedFiles` | `{ path, status }` with `status` `A`, `M` or `D`; paths relative to the repository root. |
| `ignoredFiles` | Changed files that an ignore rule dropped. |
| `newRoutes` | Routes a change reaches that have no spec. |
| `warnings` | One per unmapped file, plus adapter warnings. |

Without `--json` the same result prints as a table ([cli.md](cli.md#impact)). All paths except `changedFiles` are relative to the project root (the config's directory); a file outside it appears as a `../` path.

## Changed files

- The committed change is `git diff --name-status -M <base>...<head>`, `head` being `HEAD` unless `--head` names another ref. The three dots diff from the merge base: what the branch changed since it left `base`. The import graph and the specs are always read from the checkout, so a `--head` that is not the checked-out commit adds the warning `--head <ref> is not the checked-out commit: ...`; check that ref out to read its graph and specs (D218).
- When `head` is `HEAD` and `--no-working-tree` is not given, staged and unstaged changes to tracked files and untracked files that git does not ignore count too. With `--head` set to another ref they never do (D95). Untracked files are listed from the project root, not the repository root: an untracked file in a sibling package of a monorepo is not a change to this project (D150).
- A rename is a delete of the old path plus an add of the new one ([step 6](#6-deleted-files) says how the old path is judged); a copy is an add. A file deleted and then added again is a modification.
- git runs with `GIT_TERMINAL_PROMPT=0`, ignores the user's diff settings (relative paths, colour, external diff tools), and reads a base that starts with `-` as a revision, never as an option.
- In CI, check out the full history (`fetch-depth: 0` for `actions/checkout`). With a shallow clone git cannot find the merge base, which is a `git-error` escalation.

## Rules

Each changed file goes through these steps in order. Steps 1 to 3 decide on their own; from step 4 on, the selections add up, and any escalation wins. An ignore glob (step 2) is the weakest rule: a spec's `sources` glob, the import graph and the page directories all beat it, in that order of strength: a file that a `sources` glob matches, a file reached by the import graph from a page, a page file in a known pages directory, then your `impact.ignore`, then the built-in ignores.

### 1. smokejumper's own files

- A spec file, a `.md` file directly in `specsDir`, selects its spec. A deleted spec file, and anything else under `specsDir` (such as `.gitkeep`), is ignored.
- A YAML spec file, a `.yaml` or `.yml` file directly in `specsDir`, selects only the ids whose entries changed against the merge base of `--base` and the head. Entries are compared by their parsed values, so a comment, a blank line, the order of entries or keys and the quoting of a value change nothing; an edit that touches no entry selects nothing and does not escalate. A new file, a renamed file and a file that is not in the merge base (committed on the branch, then edited) select every spec loaded from it. When the comparison cannot be made (git fails, the file cannot be read, or the base or the current text is not a valid specs file), every spec in that file is selected and the warning `<file>: cannot compare with the base version (<why>); selecting every spec in it` says why. The current text is the checkout file, except when the working tree is off (`--head` names another ref, or `--no-working-tree`): then it is the file at that ref, read with `git show`, so `--base main --head feature` compares the entries of `feature` while `main` is checked out. A deleted YAML spec file is ignored, as a deleted `.md` file is.
- A cache file, `<cache.dir>/<spec id>.json`, selects that spec. Anything else under `cache.dir` is ignored.
- Anything under the config's `runsDir` is ignored, wherever it points (inside the project, a `../` path or an absolute path), and listed in `ignoredFiles`. Both `impact` and `run --changed` pass it, so the runs a previous `run` or `crawl` left in a custom directory never escalate (D150). The default `.smokejumper/runs/` is also a built-in ignore glob. A `runsDir` that contains the project root, the specs folder or the cache folder (`..`, or `smokejumper` over `smokejumper/specs`) would ignore app or spec changes, so it is not used: `impact` warns and the files in it are judged like any other (D218).

### 2. Ignored files

A file matching one of these globs, or a glob in the config's `impact.ignore`, is ignored and listed in `ignoredFiles`:

```text
**/*.md  docs/**  **/*.test.*  **/*.spec.*  **/__tests__/**  test/**  tests/**  e2e/**
.github/**  LICENSE*  .gitignore  .vscode/**  .claude/**  .cursor/**  .agents/**  .smokejumper/runs/**  .smokejumper/routes.txt
```

`.smokejumper/routes.txt` is the route list the bootstrap skill writes for `plan --pack --routes-file`; it holds no code, so an untracked copy never escalates `run --changed` (D251).

Not ignored, though a glob matches, when:

- a spec's `sources` glob matches the file (a Markdown file under `content/**` that a spec names selects that spec);
- the import graph walks from the file up to a page, a layout, a global file, an API route or a metadata file, as for a helper under `components/__tests__/` that a page imports, a Markdown file a page imports, or a mock under `tests/` that an API route imports (the walk is for adapters that map routes: `nextjs-app` and `astro`; the rules of step 5 then apply, so a mock only an uncovered API route imports escalates as `unmapped`);
- under `vite` and `generic`, which walk no graph, a file that a source file imports, directly or through other ignored files (`import md from './content/changelog.md?raw'`), is source, not a doc: no `sources` glob matched it, so it escalates as `unmapped`;
- it is a content page by its path, whatever the framework: `app/**/page.md` and `page.mdx` (also under `src/app/`), and `src/pages/**/*.md`, `*.mdx` and `*.astro`. `nextjs-app` and `astro` map it to a route; the other frameworks cannot, so the file escalates as `unmapped`;
- under `astro` only, it is a Markdown or MDX file under `src/content/` (a content collection; see [`astro`](#astro)): it escalates as `unmapped` unless a `sources` glob names it;
- under `astro` only, the graph cannot see `.astro` importers, so a file that any non-ignored code file imports, directly or through other ignored files (a mock under `tests/` that a util imports, which only a `.astro` component imports), and any Markdown file under `src/` that no other ignore glob names (`src/data/faq.md` that a `.astro` page imports), are kept: they escalate as `unmapped` unless a `sources` glob names them (D192). A Markdown file under `src/` in a test folder (`src/__tests__/`), or that your `impact.ignore` names, stays ignored.

A Markdown file with none of these (a README, a changelog) is still ignored, and so is a test file that nothing imports, or that only test files import. With an unreadable tsconfig an ignored code file escalates as `tsconfig-unreadable`, because it may be imported through an alias (under every framework). An ignored file that is not code (Markdown, JSON) also escalates as `tsconfig-unreadable` when a non-ignored file imports it, directly or through ignored files, because the importer check cannot be trusted either; an import written through an alias that the unreadable tsconfig cannot resolve stays invisible (D218). Any other ignored file stays ignored: a README, or a file only tests import. Markdown that a page reads at run time (`fs.readFile` of `_posts/*.md`, an Astro `glob()` loader whose `base` is outside `src/`) has no import edge, so it stays ignored and the run passes without it. Under `astro` that holds only outside `src/`: a Markdown file under `src/` (`fs.readFile` of `src/**/*.md`, say) escalates as `unmapped`, as the rule above says (D192). Name those files in the `sources` of the spec that renders them (`sources: [_posts/**]`).

### 3. Global files

A file matching one of these globs, or a glob in the config's `impact.global`, escalates (rule `global`), because it can change every page:

```text
package.json  pnpm-lock.yaml  package-lock.json  npm-shrinkwrap.json  yarn.lock  bun.lock  bun.lockb
tailwind.config.*  postcss.config.*  next.config.*  astro.config.*  vite.config.*  svelte.config.*
middleware.*  src/middleware.*  instrumentation.*  .env*  tsconfig*.json  smokejumper.config.*
```

So does any `.css`, `.scss`, `.sass` or `.less` file that is not a CSS module (`*.module.*`), and any file the adapter classifies as root-level: for `nextjs-app`, the root layout family and `global-error` in the app directory, and `middleware`, `proxy`, `instrumentation`, `instrumentation-client` and `mdx-components` at the project root or in `src/`.

Globs are matched against paths relative to the project root, dot files included, and parentheses and brackets also match literally, so `app/(shop)/**` works as written. An entry that starts with `!` takes back what the entries before it matched: with `[lib/**, "!lib/format.ts"]`, `lib/format.ts` does not match. Quote it, because YAML reads a bare `!` as a tag. A list of only such entries matches nothing. `!(a|b)` stays a pattern, so write an exception for a route group at the start of a path as `"!\\(shop)/**"`.

A file that one of these files imports is global too: the walk of step 5 stops at the first importer that matches a global glob, so a change to a helper that `tailwind.config.ts`, `next.config.mjs` or `astro.config.mjs` (a remark plugin, say) imports escalates (rule `global`), however many pages also import it. This holds for the adapters that walk the import graph (`nextjs-app`, `astro`).

### 4. `sources` globs

Every spec whose `sources` glob matches the file is selected, and the file still goes on to the next step, which can select more specs or escalate.

### 5. The import graph

For a file that exists (adapters that map routes only: `nextjs-app` and `astro`), the importers are walked upward, the file itself included, and every entry the adapter knows is collected:

- A page gives its route; a layout gives the route of every page under its directory. Route groups such as `(shop)` count for which pages a layout covers, not for the URL.
- Reaching a root-level entry (the root layout, a global file) escalates as `global`.
- Each reached route selects its specs (see [Route to spec](#route-to-spec)). A reached route with no spec goes to `newRoutes`, whether it was reached as a page or through a layout (D95).
- API routes (`route.ts`): the graph cannot see which pages fetch an API route, so a change that is, or reaches, an API route that no spec's `sources` glob matches escalates as `unmapped`, even when it also reaches pages (D95). An API route covered by a `sources` glob selects those specs.
- A change that reaches only metadata files (icons, `sitemap`, `robots`, `manifest`) and no page or API route escalates as `unmapped`, unless a `sources` glob matches it.
- Under `nextjs-app`, a change that reaches a Pages Router file (`pages/**` or `src/pages/**`, a project that mixes both routers) escalates as `unmapped`, even when it also reaches app pages, because the adapter cannot say which route that file serves (D187).

### 6. Deleted files

A deleted file can no longer be walked, so its path alone decides:

- A deleted page selects the specs of its route and never adds a new route: a deleted page with no spec adds nothing (D95).
- A deleted layout selects the specs of the pages it covered; covered pages that survive and have no spec go to `newRoutes`.
- A deleted file that git saw renamed takes the result of its new path.
- Any other deleted file that no `sources` glob selected escalates as `deleted`.

### 7. Unmapped files

A file that nothing selected and that reached no route escalates as `unmapped`, with a warning that names it. This is the fail-open rule: an unknown change runs every spec.

### Escalation

One escalation is enough: `escalated` becomes true, `affected` is every spec, and every spec's `reason` lists the files that selected it plus every escalating file. When git fails (an unknown base, a shallow clone, a directory outside any repository), the result is a single `git-error` escalation with git's message as the `detail`, never an empty result. When the project's tsconfig cannot be read (see [the import graph](#the-import-graph)), every changed file that needs the graph escalates as `tsconfig-unreadable`, with a warning that names the config and why. When a Next.js `basePath` or an Astro `base` cannot be read as a literal (see [`nextjs-app`](#nextjs-app) and [`astro`](#astro)), a changed file that reaches a page, or a deleted page or layout, escalates as `basepath-unknown`.

## New routes get drafts

A page the diff adds (or a layout change that exposes a page) with no spec is a new route. `run --changed` then writes a draft spec for it to `<run dir>/drafts/<name>.md` (never into the specs folder): the model writes it when one is available and the budget allows, else it is a skeleton (`--no-model` always gives skeletons). The report lists them in `drafts` (`route`, `file`, `drafted`), and `summary.md`, so the pull request comment, shows each in a collapsed block followed by `Adopt it: copy it into <specsDir>/ or run smokejumper plan <route>` (with no model key, `smokejumper plan --pack <route>` has your coding agent's model draft it instead, [ai.md](ai.md#plan); `<specsDir>` is the config's specs folder, `smokejumper/specs` by default). The block is HTML-escaped and otherwise verbatim, so selecting the text in the comment and pasting it into a file gives the spec the run drafted; a draft longer than 8000 characters is cut at a line end, with a line saying the full file is in the run artifact. A comment that could not read a draft says `The draft text is not shown here` instead of the adopt line. A dynamic route such as `/items/[id]` cannot be visited without a concrete URL, so it is listed as needing one and gets no draft. Drafts never gate and never change the exit code.

## Route to spec

A route that a change reaches selects every spec whose `route`:

- equals it (a trailing slash is ignored);
- matches it as a pattern: a spec for `/blog/[slug]` matches the static page route `/blog/hello`;
- or is a concrete path that the page serves when no more specific page does: a spec for `/blog/hello` is selected by a change to `app/blog/[slug]/page.tsx`. Static segments are more specific than `[x]`, then `[...x]`, then `[[...x]]`, as in Next.js.

Pages deleted in the diff still count when matching, so their specs are selected.

A spec whose route no page file serves or matches (a Next.js rewrite, a locale prefix the page tree does not have such as `/en/about`, a `pages/` route, a route a shared config prefixes) can never be selected through a page. So whenever a change reaches a page route (as a page, through a layout, or as a deleted page), every such spec is selected as well, and a warning names each: `spec X (route R) matches no page file; --changed selected it because a change reached a page route, and can otherwise select it only through sources or an escalation` (D190). A spec with `sources` globs has its own mapping and is left out, and a change that reaches no page selects none of them. This applies to the adapters that map routes (`nextjs-app`, `astro`).

With `nextjs-app` and a `basePath` in `next.config.*` (or `astro` and a `base` in `astro.config.*`), the spec routes are the paths the browser sees, so the `basePath` is stripped from each spec route before this matching: with `basePath: '/docs'`, a spec for `/docs/about` is selected by `app/about/page.tsx`, and a spec for `/docs` by `app/page.tsx`. A spec route outside the `basePath` is matched as written. A page with no spec is reported in `newRoutes` as the browser route, with the prefix (`/docs/about`, and `/docs` for the home page).

## Adapters

The config's `framework` picks the adapter.

### `nextjs-app`

The Next.js App Router, in `app/` or, when there is none, `src/app/`.

- **Pages**: `page.tsx`, `page.ts`, `page.jsx`, `page.js`, `page.mdx` or `page.md`. The route is the directory path with route groups `(x)` and parallel slots `@x` dropped and dynamic segments kept; an intercepting segment (`(.)x`, `(..)x`, `(..)(..)x`, `(...)x`) resolves to the route it intercepts. Folders starting with `_` are private and not routed.
- **Layouts**: `layout`, `template`, `loading`, `error`, `not-found`, `default`, `forbidden` and `unauthorized` cover every page under their directory. At the app root they are root-level, as is `global-error`. A parallel slot's `default` covers the directory that holds the slot.
- **API routes**: `route.ts`, `route.tsx`, `route.js`, `route.jsx`.
- **Pages Router files** (`pages/**` or `src/pages/**` with a code, MDX or Markdown extension) are not mapped to routes. A change to such a file (a deletion included), or to a file one imports, escalates as `unmapped` (unless an earlier rule, `global` or `tsconfig-unreadable`, applies), even when a spec's `sources` glob matches it: the walk cannot say which route the Pages Router file serves, so `sources` do not narrow it (D187).
- **Metadata files**: `icon`, `apple-icon`, `opengraph-image` and `twitter-image` (optionally numbered, as code or images, plus `opengraph-image.alt.txt` and `twitter-image.alt.txt`), `favicon.ico` at the app root, `sitemap`, `robots` and `manifest`.
- **Global files**: `middleware`, `proxy` (the Next.js 16 name for middleware), `instrumentation`, `instrumentation-client` and `mdx-components` (Next injects it into every MDX page, so nothing imports it and a component it imports reaches every MDX page), at the project root or in `src/`.
- **`basePath`**: read from `next.config.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` at the project root with a regex, never by running the config. It must be one string literal (`basePath: '/docs'`, quoted any of three ways, no substitution). Comments are ignored, so a commented-out `// basePath: '/docs'` does not count. No config, or a config that is one object literal (`export default { ... }`, `module.exports = { ... }`, such an object bound to a name and exported later, or wrapped in a call such as `withMdx({ ... })`) that never mentions `basePath` outside comments, means none. A config whose exported value is not one object literal (`module.exports = require('../../next.base.config')`, `export default createConfig()`, a function) or that spreads another object into itself (`{ ...shared }`) is unknown, because the shared part may set `basePath` (a spread inside a nested object, an array or a call does not count). A config file that exists but cannot be read (a permissions error, a directory named `next.config.js`) is unknown too; only a missing file means none. Unknown also covers a `basePath` that is anything else (`process.env.X`, a ternary, a shorthand `{ basePath }`, a literal nested in another object such as `env: { basePath: '/docs' }` or in an object the file does not export, two different values). Whenever it is unknown, every changed file that reaches a page route, and every deleted page or layout, escalates as `basepath-unknown` with a warning naming the config, because the spec routes cannot be matched to pages. To narrow it again, write the literal in the config, or add `sources` globs to your specs.

### `astro`

Astro file-based routing in `src/pages/`.

- **Pages**: `.astro`, `.md` and `.mdx` files. `index` stands for its directory (`src/pages/index.astro` is `/`, `src/pages/blog/index.md` is `/blog`), `[slug]` and `[...slug]` segments stay as written (in a file name or a folder), and a file or folder whose name starts with `_` is not routed.
- **`base`**: read from `astro.config.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` at the project root with the same literal reader as the Next.js `basePath` (D189). With `base: '/repo'` (the usual GitHub Pages setup) a spec written for `/repo/about` is selected by `src/pages/about.astro`, a spec for `/repo` by the index page, and a page with no spec is reported in `newRoutes` as `/repo/pricing`. A `base` that is not one string literal, a config that is not one object literal (or spreads another object), or a config file that exists but cannot be read, is unknown and escalates a change that reaches a page as `basepath-unknown`. The word `base` is common: an identifier named `base` anywhere outside the exported object (`const base = ...`, `path.base`) also reads as unknown, which only costs a broader run.
- **Content collections**: a `.md` or `.mdx` file under `src/content/` is rendered by a page through `getCollection`, which the import graph cannot see. It is never ignored as docs. It escalates as `unmapped` unless a spec's `sources` glob names it, so add `sources: [src/content/blog/**]` to the spec of the page that renders that collection to select only that spec. Other frameworks do not have this rule. Limits (D192): Markdown outside `src/` (a content loader that reads `docs/**` or `content/**`) and a deleted ignored file stay ignored, since the graph cannot see a `.astro` importer; name such files in a spec's `sources` globs.
- Nothing else is classified. The import graph reads code and MDX files but not `.astro` ones, so it cannot see which pages import a component, a layout or a util. Under `astro`, therefore, a change to anything that is not itself a page (a component, a layout, a `.ts` file, a style, an image) escalates as `unmapped` unless a spec's `sources` glob matches it, even when the walk reaches an MDX page: that page may be one of several importers (D188). Edit a page file, or add `sources` to the specs that use the component, to narrow it. Global files (including `astro.config.*` and what it imports) escalate as `global` first.

### `vite`

A Vite single-page app: the generic adapter, plus `index.html` and `src/main.*` as global files (every page loads them). It does not walk the import graph, so a source file selects specs through `sources` globs only and otherwise escalates as `unmapped`.

### `generic`

Classifies nothing, so only steps 1 to 4 and 7 apply: a changed source file that no ignore, global or `sources` glob matches escalates to every spec. This is coarser but still correct; `sources` globs in your specs are what narrow it. `nextjs-pages`, `remix` and `react-router` run this adapter, with a warning.

## The import graph

- The files are what `git ls-files -co --exclude-standard` lists in the project: tracked files plus untracked files git does not ignore, minus files deleted from the working tree. Outside a git repository, a directory walk is used that skips `node_modules`, `.next`, `dist` and `.git`.
- Code files are `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts`. Their imports are read with TypeScript's `preProcessFile`: static imports and re-exports, dynamic `import()` and `require()`, plus `export * as ns from '...'`, which `preProcessFile` does not report and a regex pass adds; the namespace may be a `$` name (`export * as $api from`) or a string (`export * as "x" from`). `export type * as` is not read (it carries no runtime import).
- `.astro` files are not read (under `astro` that makes a walk from a non-page file inconclusive, see [`astro`](#astro)).
- `.mdx` files are importers too. A regex reads their top-level `import` statements (`import X from '...'`, a named import over several lines, a bare `import '...'`, the compact `import{a}from'...'`) and re-exports (`export { default as Chart } from '...'`, `export * from '...'`, `export * as ns from '...'`), skipping fenced code blocks, and resolves them like a code file's. A statement counts where it starts: at the start of a line or after a `;`, so `import A from './a'; import B from './b'` reads both, while an `import` in the middle of a sentence reads none (D220). So a component shared by an MDX page and a TSX page selects both, and a component an `.mdx` component imports reaches the pages that import that component. Imports inside JSX expressions are not read.
- Paths are compared case-insensitively on a case-insensitive file system, so `./Header` and `./header` are one file.
- A CSS module (`*.module.css`, `.scss`, `.sass`, `.less`) is an importer of what it pulls in: each `@import`, each Sass `@use` and `@forward` with a quoted target (the `as`, `with`, `show` and `hide` clauses are ignored; `@use 'sass:math'` and URLs add nothing) and each `composes: x from '...'`. A change to a composed module therefore reaches the code that imports the module that composes it. Sass and Less imports without an extension are looked up next to the file, also as an underscore partial, then as a directory with an index (`@use './theme'` finds `theme/_index.scss` or `theme/index.scss`). Only style modules are scanned: a changed plain stylesheet or partial still escalates as `global` (D221).
- Specifiers resolve with TypeScript's module resolution and the project's `tsconfig.json` (else `jsconfig.json`), `paths` included, with `allowJs` forced on. The configs listed in `references` (a file, or a directory with a `tsconfig.json`; followed recursively) are loaded too, each with its own `paths`, and tried after the root config. A config that cannot be read or parsed, an `extends` that cannot be found, or a reference that is missing is never skipped silently: it makes every changed file that needs the graph escalate as `tsconfig-unreadable`. Imports of `.css`, `.scss`, `.sass`, `.less`, `.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` and `.json` files, and any specifier TypeScript cannot resolve, are tried as literal paths, relative or through `paths` and `baseUrl`. Bundler queries such as `?url` and `?raw` are dropped. A package is left out when its file really lies in `node_modules`; a workspace package that `node_modules` links to a folder of the project (`@acme/ui` to `packages/ui`) is followed through its real path (D222). Install dependencies before running `impact` or `run --changed`: a `tsconfig.json` that `extends` a package (`astro/tsconfigs/strict`, `@tsconfig/node22`, `next/tsconfig`) cannot be read until that package is installed, so in a fresh clone every change escalates as `tsconfig-unreadable` and runs every spec.

## Monorepos

The project root may be a subdirectory of the repository. A committed or tracked change to a file outside it, a workspace package the app imports through `node_modules` included, escalates as `unmapped` (`outside the project root`) unless an ignore glob matches its repository-relative path. An ignore glob is the weakest rule here too, for Markdown: a `.md` or `.mdx` file outside the project root that a spec's `sources` names (`sources: ['../../packages/content/**']`, relative to the project root) selects that spec, and one that the import graph reaches from a page is judged as in [step 2](#2-ignored-files). Any other file that an ignore glob matches stays ignored there. An untracked file outside the project root is not listed at all (D150), so a new file in a sibling package does not run every spec until it is committed or staged.

## What the map cannot see

Data-layer changes (a page that fetches an API route), CSS-in-JS defined away from its component, and imports built at runtime are invisible to the graph. The API-route and unmapped rules escalate the cases they can detect; for the rest, add `sources` globs to the specs that depend on such files. Markdown read at run time is ignored like any `.md` (see step 2), except under `astro`, where Markdown under `src/` escalates (D192); other file types read at run time escalate as `unmapped`.
