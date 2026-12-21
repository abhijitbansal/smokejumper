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
```

- `npm run dev` starts the Vite dev server.
- `npm run build` type-checks (`tsc --noEmit`) and writes the static site to `dist/`. It uses relative paths, so `dist/` opens from any folder or host.
- `npm run preview` serves `dist/` locally.
- `npm run check:commands` checks that every `npx smokejumper ...` line on the page exists in `docs/cli.md` and `docs/review.md`.

The first line installs from the committed `pnpm-lock.yaml` and also refreshes it when `package.json` changes. The `playwright` dev dependency is only for taking screenshots of the built page with an external checker; the site itself does not use it.

## Where things are

- `src/content.ts`: every word on the page, and the capture list. Change copy here only.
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
