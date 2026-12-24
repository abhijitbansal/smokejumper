# smokejumper 0.3.0 showcase videos: shot specs

Two make-motion film specs (poster look, 16:9, local Kokoro voiceover, synthesised `pulse` music bed and cues):

- `teaser.film.json`: about 87 s, 22 shots, the checkout page story, a "NEW IN 0.3.0" segment, a "COMING IN 0.4.0" card.
- `walkthrough.film.json`: about 174 s, 32 shots, the tour, the 0.3.0 segment, the 0.4.0 cards.

The videos and the stills are not committed. Every `src` in the specs is relative to the `assets/` folder next to the spec. To render, rebuild that folder:

- `rep-*.png`: Day-theme screenshots of a `report.html` made by `smokejumper crawl` on `fixtures/buggy-shop` with `SMOKEJUMPER_RUN_ID_HOST=0`, taken at 1600x900 and device scale 2.
- `checkout@375.png`, `checkout@768.png`, `checkout@1440.png`: the `screenshots/` of the same run.
- `spec-legend.png`: `site/public/captures/spec-legend.png`.
- `cli-summary-crop.png`: a crop of `site/public/captures/cli-summary.png` that leaves out the report path lines.
- `cli-progress-teaser.mp4` (4.4 s) and `cli-progress-walkthrough.mp4` (6 s): cuts of `site/public/captures/cli-run.mp4`. That clip is the 0.3.0 recording (`smokejumper 0.3.0 crawl`, run from `/private/tmp/demo/buggy-shop`, a copy of `fixtures/buggy-shop`, with `SMOKEJUMPER_RUN_ID_HOST=0`). The cuts keep the banner line with the version, the start of the progress bar and the end of the run, and leave out the middle.

Then run `node <make-motion>/scripts/make.mjs <spec> --json --out <file>.mp4`.

The 0.4.0 cards say only what `docs/superpowers/specs/2026-12-19-v0.4-notes.md` lists, as planned and not built. The signed-in crawl shot (`safe`) shows output copied from a real run: `smokejumper crawl --auth me --verbose` against a local signed-in test app, which printed the safety warning and the three skipped paths. The warning's second line is wrapped to fit the 80-column code box; the command is shortened to `$APP_URL`.

## 0.4.0

- `walkthrough-0.4.0.film.json`: 243 s, 38 shots, the same look and voice. The tour, then the part that is new, then a before and after: the checkout bug is fixed and another link broke. After it comes a run that passes only because it checked less, then the charts, `exclude`, ignoring from the report, the one file to send and the zip.
- Every picture of a new feature carries a red "NEW IN 0.4.0" bar. `frame-0.4.0.py` draws it into the first set of pictures and the `compare` clip. The seven later pictures (`new-less`, `new-charts`, `new-send`, `new-zip`, `new-ignore`, `new-exclude`, `new-sizes`) have the same bar in the same font (Archivo, from the site), drawn when they were taken.
- The pictures come from real runs of copies of `fixtures/buggy-shop` with 0.4.0, at its four default screen sizes, with `SMOKEJUMPER_RUN_ID_HOST=0`. Between the last two crawls, the Email field got its label and `/about` got a link to a page that is not there. The typing in the `compare` clip is animated; its output is real.
- `new-config`, `new-setup` and `new-exclude` were taken again, from later runs on demo copies with the YAML config, so the run reference, the commit, the start time and the duration in `new-setup` are not those of the other pictures. `new-config` shows the first lines of `smokejumper init --print-config`, soft-wrapped as an editor wraps them. `new-exclude` shows the `exclude:` lines of the config of its run. Each keeps the bar of the picture it replaced.
- `new-less` compares a run that fails with a run that passes after `/blog` was excluded, a flow lost its expectation and a budget was removed. `new-less` and `new-ignore` leave out a band in the middle of the page. Nothing in them is retyped.
- Screens are shown in their own colours (`"treatment": "none"`): the look's duotone made their text unreadable.

## 0.5.0

- `walkthrough-0.5.0.film.json`: 107 s, 19 shots, the same look, voice, music bed and cues. It starts with our own test of 0.4.0, where about half of the "Must fix" problems were false, then shows the sites, the figures of 0.5.0, what is new, the score and what is still weak. The figures are those of `packages/cli/CHANGELOG.md` and D522.
- `frame-0.5.0.mjs` makes the five stills: `node frame-0.5.0.mjs <practice site report.html> <shop report.html> <assets folder>`. The report parts are photographed as they are. The red bar and the page with the site names are drawn.
- The reports come from two crawls with 0.5.0 and `SMOKEJUMPER_RUN_ID_HOST=0`: `fixtures/held-out-vite` (the colour and the cookie banner) and `fixtures/buggy-shop` with `--max-pages 25` (the fix list and the AI suggestions). The AI suggestions are a real review by a coding agent of the pack that `smokejumper review --max-pages 5` wrote.
- The names in the picture of the sites are the ones on the website's "tested" section. Those sites are not partners and took no part.
- The video and the stills are not committed.
- `short-done.film.json` (25 s), `short-command.film.json` (30 s) and `short-false-alarms.film.json` (29 s): three square shorts for the announcement, one idea each, with no sound and readable without it. Pictures: `node frame-shorts.mjs <practice site run folder> <shop run folder> <shop address> <assets folder>`, from crawls of `fixtures/held-out-vite` and of `fixtures/buggy-shop` (`--max-pages 25`) with 0.5.0 and `SMOKEJUMPER_RUN_ID_HOST=0`, while the shop is running. Nothing in them is drawn or retyped. The texts that go with them are in `docs/launch/launch-posts.md`.
