# smokejumper showcase site

The scroll-driven page that shows what smokejumper 0.10.0 does. A self-contained Vite, React and TypeScript project. It is not a workspace package and not part of the npm package (see D375 in `docs/DECISIONS.md`). It deploys to GitHub Pages from `main` through `.github/workflows/pages.yml` (a push to `main` that changes `site/`) once the owner switches Pages on in the repository settings (source: GitHub Actions); until then nothing is published.

## Commands

Run them from this folder (`site/`).

```
npx -y pnpm@12.23.0 install --ignore-workspace
npm run dev
npm run build
npm run preview
npm run check:commands
npm run check:build
```

- `npm run dev` starts the Vite dev server.
- `npm run build` type-checks (`tsc --noEmit`) and writes the static site to `dist/`. It uses relative paths, so any web server can serve `dist/` from any folder; opened straight from disk, the browser blocks the main page's script.
- `npm run preview` serves `dist/` locally.
- `npm run check:commands` first runs four self-tests (`scripts/changelog.selftest.mjs`, `scripts/check-commands.selftest.mjs`, `scripts/check-cleanup.selftest.mjs`, `scripts/link-preview.selftest.mjs`), then checks the pages and the clean-up steps of `docs/uninstall.md`. Every `npx smokejumper ...` line must exist in `docs/cli.md`: the command, its subcommand, and each flag, which counts only when the help block of **that** command (or the global block) lists it (`scripts/cli-docs.mjs`; before 0.4.0 a flag passed when its text stood anywhere in the docs). The How it works page is held to the same command check, and its `smokejumper@` and `playwright@` versions must be the pins of the Try it page. The Try it prompts must hold a phrase of `skills/smokejumper/SKILL.md` in the words the user says, and the version pin must match it. Every `npx playwright` line must name the Playwright version of `docs/quickstart.md`. The six slash commands must exist in `commands/` with the one-line job the site gives, and be rows of the "Jobs by first word" table of the skill. The two config excerpts of the main page must be lines of what `packages/cli/src/init/config-template.ts` writes, with each setting that is off at the default of `packages/spec/src/config-reference.ts`. Every setting that a YAML block of the How it works page or of the README's Config section names must be a setting of that reference (`scripts/config-settings.mjs`); values are not checked there. The clean-up (`scripts/check-cleanup.mjs`) must run in order (saved sign-ins first, git and `skills status` looked at before anything is removed, `.gitignore` last), remove each slash command file with its own `rm` line (no glob, no folder, no file that `skills install` does not write), and never use `git checkout -- .gitignore` or `rm -rf`. The lines it cannot check (shell, git and npm lines) are printed apart.
- `npm run check:build` (after a build) checks that `dist/try.html` exists, that the top bar of the main page links to it, that the try page links back and marks itself `aria-current="page"`, that its commands are in the markup (it reads with scripts off), that no link is root-absolute, that `favicon.svg` is the parachute of the report (`THEME.favicon` in `packages/report/src/html/theme.ts`), that the top bar of every page links to the npm package, that the main page has a `<noscript>` link to the Try it page, that no inline script hides the try page's cards (the module adds the `js` class itself), and that both pages have a skip link and the Try it link inside a `<nav>`. For `dist/how.html` it checks the title, the links to and from the other pages, `aria-current`, the skip link, that the commands, diagram captions and sequence steps are in the markup, that each drawn diagram has its list, that the reference docs it links exist in `docs/`, and that no link is root-absolute. It also checks that the cards of the section "The config" are in the markup, and that the Try it page and the section menu link to it.

The first line installs from the committed `pnpm-lock.yaml` and also refreshes it when `package.json` changes. The workflow `.github/workflows/site.yml` runs the same install, the build, `check:commands` and `check:build` on a pull request that touches `site/`, and `.github/workflows/pages.yml` runs both checks before it deploys.

## Where things are

- `src/content.ts`: every word on the page, and the capture list. Change copy here only.
- `try.html`, `src/try-main.tsx`, `src/try/TryApp.tsx`, `src/try-content.ts`, `src/styles/try.css`: the Try it page, a second page of the site (a short start: `check:build` fails when it has more than 650 words, and detail goes to `docs/`). `scripts/prerender-try.mjs` writes its text into `dist/try.html` after the build, so it reads with scripts off. Its words live in `src/try-content.ts`; `npm run check:commands` checks them.
- `ci.html`, `src/ci-main.tsx`, `src/ci/CiApp.tsx`, `src/ci-content.ts`: the CI page: setting up GitHub Actions with the skill and without it. It uses `try.css` and `how.css`, is prerendered by the same script and has the word limit of the Try it page. `check:commands` checks its commands, prompts, settings and version; `check:build` checks that they are in the markup.
- `how.html`, `src/how-main.tsx`, `src/how/HowApp.tsx`, `src/how-content.ts`, `src/styles/how.css`: the How it works page. It reads like the Try it page (it uses `try.css` too) and is prerendered by the same script. Its facts come from the source in `packages/` and from real runs: when the CLI changes what it writes or how it works, change `how-content.ts` in the same pull request. Of those facts, the checks read only the commands, the versions and the setting names of the YAML blocks.
- `changelog.html`, `src/changelog-main.tsx`, `src/changelog/ChangelogApp.tsx`, `src/changelog-content.ts`, `src/styles/changelog.css`: the Changelog page. What each release changed is read from the section "What changed" of the repository `README.md` when the site is built (`src/lib/changelog.ts`), so it is written once. `check:build` fails when a change is missing or the newest release is not `site.version`. The day of a release is added to `released` once it is on npm.
- `src/components/Diagram.tsx`: the three diagram shapes (sequence, flow, folder tree), drawn as HTML from plain data, with no library. `src/components/Prose.tsx` and `PageNav.tsx`: what the reading pages share.
- `public/og.png`: the picture of a shared link, 1200 x 630, drawn by `node scripts/og/draw.mjs` from `scripts/og/og.html`. The tags stand in the head of each of the five pages; `scripts/link-preview.mjs` checks them in the built files.
- `src/scene/`: the hero 3D scene (three.js, its own shaders), its still poster (`Still.tsx`) and the pinned drop stage.
- `src/sections/`: one file per scroll section.
- `src/sections/Compare.tsx`: the pinned stage of compare and history (a chart whose lines are set against their own median), then the three parts: compare, history, run setup.
- `src/components/SectionsMenu.tsx` and `src/lib/menu.ts`: the section menu under 76 rem on every page. `src/components/Capture.tsx` and `src/lib/motion.ts`: the screenshot, video and text-card frames.
- `src/lib/`: the single frame loop (Lenis), reveals and math helpers. `menu.ts` and `motion.ts` have no import, so `check-build.mjs` runs them under Node.
- `src/styles/`: tokens, base, stages and sections.
- `CAPTURES.md`: the screenshots on the page, what each must show and how to replace one.

## Behaviour to keep

- Reduced motion: no smooth scrolling and a still render of the scene; every section stays readable. The recording does not start by itself (it shows its poster); otherwise it starts and has a Pause button.
- Under 76 rem every page shows a "Sections" menu (a native `<details>`): it opens with scripts off, Escape closes it and puts focus back on its button, and a click or focus outside closes it. From 76 rem the bar shows the links.
- The CI link is a pill in the bar from 42 rem and How it works from 54 rem; both are entries of the Sections menu under 76 rem. The GitHub and npm links are in the bar from 40 rem. The bar must not overflow at any width from 320 to 1600 px.
- A diagram never makes a page scroll sideways: under 38 rem of its own width a sequence stacks and names who talks to whom. Diagram text is 12 px or more.
- A capture with no `src` is a card, never an empty frame.
- No WebGL, or `?still` in the address: the hero shows the SVG poster instead of the 3D scene.
- Nothing loads from outside this folder: fonts are bundled, there is no analytics and no CDN.
- No host name, home path or personal email in any file here.
