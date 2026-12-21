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

- `walkthrough-0.4.0.film.json`: about 185 s, 29 shots, the same look and voice. The tour, then the part that is new, then a before and after: the checkout bug is fixed and another link broke.
- Every picture of a new feature carries a red "NEW IN 0.4.0" bar. `frame-0.4.0.py` draws it into the pictures and the `compare` clip.
- The pictures come from two real crawls of a copy of `fixtures/buggy-shop` with 0.4.0 (`crawl`, `compare`, `history`, `init`, `skills install`), run with `SMOKEJUMPER_RUN_ID_HOST=0`. Between the two, the Email field got its label and `/about` got a link to a page that is not there. The typing in the `compare` clip is animated; its output is real.
- Screens are shown in their own colours (`"treatment": "none"`): the look's duotone made their text unreadable.
