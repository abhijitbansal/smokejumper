# smokejumper promo film: review

Film: `film.json` (15 shots, look `keynote`, 16:9, voice `af_heart`, bed `drift`, captions on). Render: `out/smokejumper-promo.mp4`, 88.2 s, 20.0 MB; web copy `out/smokejumper-promo-web.mp4`, 1280 px wide, 4.3 MB (ffmpeg, crf 28). Measured by the build: loudness -16 LUFS, true peak -4.6 dB. Nobody listened to it.

Storyboard: skipped (the owner chose length and format in the session; no pause for a plan page).

## Each shot, as a stranger sees it

1. `hook`: a line of type, "Every change can break a page nobody opened."
2. `crawl`: a terminal card types the crawl command and prints a FAIL summary.
3. `how`: four boxes in a row, Crawl, Three widths, Code checks, Report.
4. `catch`: a list of six things the checks catch, one per sentence.
5. `code-decides`: a line of type, "Code decides pass or fail. No model. No API key."
6. `verdict`: the top of the report with the red FAIL box.
7. `gating`: a close view of the first gating results.
8. `routes`: one row of the Routes tab with thumbnails.
9. `specs`: a YAML spec file typed on.
10. `changed`: two cards, every run against a pull request run.
11. `signin`: a terminal card runs `auth from-chrome user`.
12. `security`: the Findings tab filtered to security, then a close view of three rows.
13. `agent`: three steps the coding agent takes.
14. `install`: three install commands.
15. `close`: the name, the closing line and `npm i -D smokejumper`.

## Notes

- P1 · 5.0 s · `crawl` · the output lines are from `run` on the test shop, not from `crawl`, and the summary line is shortened to fit the card → acceptable for a promo; the numbers (107 pages, 9 gating) are the real run's · stays.
- P1 · 56 s · `signin` · the three output lines are shortened from the real ones, and `12 cookies` and the origin are examples → say so here; the command is real · stays.
- P2 · 41 s · `routes` · the row is mostly white space and its text is small → a tighter region would lose the thumbnails · stays.
- P2 · 0 s and 29 s · `hook`, `code-decides` · the build notes 38 percent of the frame empty above the type → the look's own layout · stays.
- P2 · 33 to 45 s · three `screen` shots in a row → they are the report walk, one subject · stays.
- Fixed before this render: the verdict shot showed no FAIL box (the screenshot was scrolled); captions covered two screenshots; terminal lines ran past their cards; a highlight mark landed above the FAIL box and was removed.

## Truth check

- Shows 0.2 features (`auth`, the security check, YAML specs, `skills install`); npm has 0.1.0 until 0.2.0 is published.
- The GitHub Action is not shown.

## Rebuilding

- Film: run make-motion's `make.mjs film.json --json --out out/smokejumper-promo.mp4` in this folder. `out/` is git-ignored.
- Web copy: `ffmpeg -i out/smokejumper-promo.mp4 -vf scale=1280:-2 -c:v libx264 -crf 28 -preset slow -c:a aac -b:a 96k -movflags +faststart web/smokejumper-promo.mp4`. `web/` is git-ignored; the committed copy is `../smokejumper-explainer.assets/the-whole-tool-in-90-seconds.mp4`.
- Page: run make-explainer's `build.mjs smokejumper.explainer.json --out ../smokejumper-explainer.html` after the web copy exists.
- Screenshots in `assets/` come from one `smokejumper run` of `fixtures/buggy-shop` (run `promo/20261216-104712-9332`). `sample-report/` was replaced after the 0.3.0 final review by a crawl with the AI review, the AI anomalies and a previous run (all three made-up sample data); see `docs/README.md`.
