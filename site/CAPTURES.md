# The captures on the site

There are eleven ids below. Eight are a real screenshot or recording of the rebuilt report or the CLI, in `site/public/captures/`, each with a `src` in `site/src/content.ts`. The three of 0.4.0 (`report-compare`, `report-setup`, `cli-compare`) have no file yet: the owner makes them, and until then the frame is a card (see Until a src is set). Each frame carries `data-capture="<id>"`. The terminal recording `cli-run` is an MP4 whose `poster` is `cli-run.png`.

They are made against the fixture shop only (synthetic data, no real site, no real names, no home folder in the frame).

## Replace a capture

1. Put the new file in `site/public/captures/` (PNG, WebP or JPG for a still; MP4 or WebM for `cli-run`).
2. In `site/src/content.ts`, find the id in `captures` and set `src: './captures/<file>'` (relative: the site is served under a sub-path). For a video also set `kind: 'video'` and a `poster`.
3. Keep the file's width-to-height ratio close to the `ratio` below. The frame reserves that space, so a different ratio is cropped, not reflowed.
4. Delete nothing else: the `card` of the id stays in `content.ts` and is simply not drawn once `src` is set.
5. Run `npm run build` and `npm run check:build` in `site/`.

## The ids

| id | ratio (w/h) | what it must show |
| --- | --- | --- |
| `report-overview` | 1.6 | The Overview tab of a failing run of the fixture shop: the verdict line, the four-level legend (Must fix, Should fix, Worth a look, Ignored), the first fixes. |
| `report-routes` | 1.6 | The Routes tab: routes with the result at each of the three widths (375, 768, 1440) and a thumbnail. |
| `report-perf` | 1.6 | The Performance tab of a run that has a previous run: slow loads over 5 s and over 10 s, and the change since the previous run. |
| `report-a11y` | 1.6 | The Accessibility section with one finding open: impact, element, HTML and the axe help link. |
| `cli-run` | 1.45 | A terminal recording (video, or a still) of a crawl of the fixture shop: the banner, finished passes, the live progress bar. Dark terminal, 100 columns. |
| `cli-summary` | 1.45 | The closing summary box of a failing run: the verdict, Must fix and Should fix counts, three fixes, the slowest pages, the report link. |
| `spec-legend` | 1.3 | A spec file in an editor: the legend block at the top and at least one each of `# from: you`, `# from: plan skeleton` and `# from: ai`. |
| `ai-review` | 1.6 | The AI review (advisory) section of a report: the routes reviewed, the routes left out, and the findings. |
| `report-compare` | 1.6 | The Compare tab of a run that has earlier runs, on the fixture shop: the picker with one earlier run chosen; then new, fixed, "fails the run now", still there, slower and faster; at least one row of "not checked in this run"; the table of earlier runs with its trend line. |
| `report-setup` | 1.6 | The "Run setup" fold open under the header: the config file, the settings that differ from the default first, the flags, the names of the environment variables, the commit, the branch and the uncommitted files with their status. Fixture shop only: no real path, no key. |
| `cli-compare` | 1.45 | A dark terminal, 100 columns: the `compare:` line that a run prints when there is an earlier run, then the output of `npx smokejumper compare` (new, fixed, slower, not checked in this run), and the closing `report:` line. |

## Until a src is set

A capture with no `src` is not a hole and not a broken image. The frame keeps its ratio, so nothing moves when the file arrives. It shows a card: a thin strip of the site's fire-line tape along the top edge, the name of what will be shown (`card.title`, large), and one true line about it (`card.caption`, small mono). It has no `<img>`, so there is no alt text to read twice. Set `src` and the card goes.

Alt text for each id is in `content.ts` next to its `src`; update it if the real frame shows something different.
