# smokejumper 0.3.0 showcase videos: shot specs

Two make-motion film specs (poster look, 16:9, local Kokoro voiceover, synthesised `pulse` music bed and cues):

- `teaser.film.json`: about 94 s, the checkout page story, a "NEW IN 0.3.0" segment, a "COMING IN 0.4.0" card.
- `walkthrough.film.json`: about 175 s, the tour, the 0.3.0 segment, the 0.4.0 card.

The videos and the stills are not committed. Every `src` in the specs is relative to the `assets/` folder next to the spec. To render, rebuild that folder:

- `rep-*.png`: Day-theme screenshots of a `report.html` made by `smokejumper crawl` on `fixtures/buggy-shop` with `SMOKEJUMPER_RUN_ID_HOST=0`, taken at 1600x900 and device scale 2.
- `checkout@375.png`, `checkout@768.png`, `checkout@1440.png`: the `screenshots/` of the same run.
- `spec-legend.png`: `site/public/captures/spec-legend.png`.
- `cli-summary-crop.png` and `cli-progress.mp4`: crops of `site/public/captures/cli-summary.png` and `cli-run.mp4` that leave out the path and branch lines. The clip was recorded on the 0.2.0 build and starts after the banner has scrolled away.

Then run `node <make-motion>/scripts/make.mjs <spec> --json --out <file>.mp4`.

The 0.4.0 cards say only what `docs/superpowers/specs/2026-12-19-v0.4-notes.md` lists, as planned and not built. The spec of the signed-in crawl shot (`safe`) shows the warning format of `docs/cli.md`, with example paths: it is not a captured run.
