# The captures on the site

Each of the eight ids below is a real screenshot or recording of the rebuilt report or the new CLI, in `site/public/captures/`, and each has a `src` in `site/src/content.ts`. Each frame carries `data-capture="<id>"`. The terminal recording `cli-run` is an MP4 whose `poster` is `cli-run.png`.

They are made against the fixture shop only (synthetic data, no real site, no real names, no home folder in the frame).

## Replace a capture

1. Put the new file in `site/public/captures/` (PNG, WebP or JPG for a still; MP4 or WebM for `cli-run`).
2. In `site/src/content.ts`, find the id in `captures` and set `src: './captures/<file>'` (relative: the site is served under a sub-path). For a video also set `kind: 'video'` and a `poster`.
3. Keep the file's width-to-height ratio close to the `ratio` below. The frame reserves that space, so a different ratio is cropped, not reflowed.
4. Run `npm run build` in `site/`.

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

Alt text for each id is in `content.ts` next to its `src`; update it if the real frame shows something different.
