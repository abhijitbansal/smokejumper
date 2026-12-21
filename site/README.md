# smokejumper showcase site

The scroll-driven page that shows what smokejumper 0.3.0 does. A self-contained Vite, React and TypeScript project. It is not a workspace package and not part of the npm package (see D375 in `docs/DECISIONS.md`). It deploys to GitHub Pages from `main` through `.github/workflows/pages.yml` (a push to `main` that changes `site/`) once the owner switches Pages on in the repository settings (source: GitHub Actions); until then nothing is published.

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
- `npm run check:commands` checks that every `npx smokejumper ...` line on both pages exists in `docs/cli.md` and `docs/review.md`, that the Try it prompts and the version pin match `skills/smokejumper/SKILL.md`, and that the Playwright version matches `docs/quickstart.md`. It also checks the order of the clean-up (saved sign-ins first, `.gitignore` last, git looked at before anything is removed), refuses `git checkout -- .gitignore` and `rm -rf`, and prints the lines it cannot check (shell, git and npm lines) apart.
- `npm run check:build` (after a build) checks that `dist/try.html` exists, that the top bar of the main page links to it, that the try page links back and marks itself `aria-current="page"`, that its commands are in the markup (it reads with scripts off), that no link is root-absolute, that the main page has a `<noscript>` link to the Try it page, that no inline script hides the try page's cards (the module adds the `js` class itself), and that both pages have a skip link and the Try it link inside a `<nav>`.

The first line installs from the committed `pnpm-lock.yaml` and also refreshes it when `package.json` changes. The workflow `.github/workflows/site.yml` runs the same install, the build, `check:commands` and `check:build` on a pull request that touches `site/`, and `.github/workflows/pages.yml` runs both checks before it deploys.

## Where things are

- `src/content.ts`: every word on the page, and the capture list. Change copy here only.
- `try.html`, `src/try-main.tsx`, `src/try/TryApp.tsx`, `src/try-content.ts`, `src/styles/try.css`: the Try it page, a second page of the site (a practical how-to). `scripts/prerender-try.mjs` writes its text into `dist/try.html` after the build, so it reads with scripts off. Its words live in `src/try-content.ts`; `npm run check:commands` checks them.
- `src/scene/`: the hero 3D scene (three.js, its own shaders), its still poster (`Still.tsx`) and the pinned drop stage.
- `src/sections/`: one file per scroll section.
- `src/lib/`: the single frame loop (Lenis), reveals and math helpers.
- `src/styles/`: tokens, base, stages and sections.
- `CAPTURES.md`: the screenshots the page waits for and how to switch each on.

## Behaviour to keep

- Reduced motion: no smooth scrolling and a still render of the scene; every section stays readable.
- No WebGL, or `?still` in the address: the hero shows the SVG poster instead of the 3D scene.
- Nothing loads from outside this folder: fonts are bundled, there is no analytics and no CDN.
- No host name, home path or personal email in any file here.
