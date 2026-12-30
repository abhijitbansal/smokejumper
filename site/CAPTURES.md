# The captures on the site

There are thirteen ids below. Each is a real screenshot or recording of the rebuilt report or the CLI, in `site/public/captures/`, with a `src` in `site/src/content.ts`. Each frame carries `data-capture="<id>"`. The terminal recording `cli-run` is an MP4 whose `poster` is `cli-run.png`.

All of them were last taken with smokejumper 0.8.1 from npm, on 2026-12-30. After a release that changes the report or the terminal output, take them again and draw `public/og.png` new (it holds `report-overview`).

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
| `report-overview` | 1.6 | The Overview tab of a failing run of the fixture shop: the verdict line with how much was checked, the file to send, the four-level legend (Must fix, Should fix, Worth a look, Ignored), and the one list of what to fix first with a picture of the element. |
| `report-routes` | 1.6 | The Routes tab: a route with the result at each of the four screen sizes (375, 768, 1536, 1728) and a thumbnail. |
| `report-perf` | 1.6 | The Performance tab of a run that has a previous run: slow loads over 5 s and over 10 s, and the change since the previous run. |
| `report-a11y` | 1.6 | The Findings tab filtered to Accessibility, with one finding open: importance, element, HTML, the axe help link, the four picture folds and the Ignore button. The accessibility gate is off, so it sits under Should fix. |
| `cli-run` | 1.45 | A terminal recording (video, or a still) of a crawl of the fixture shop at four screen sizes: the banner, finished passes, the live progress bar, the summary box. Dark terminal. |
| `cli-summary` | 1.45 | The closing summary box of a failing run: the verdict, Must fix and Should fix counts, three fixes, the slowest pages, the report link. |
| `spec-legend` | 1.3 | A spec file in an editor: the legend block at the top and at least one each of `# from: you`, `# from: plan skeleton` and `# from: ai`. |
| `ai-summary` | 1.6 | The Overview tab after an AI review: the verdict of the code checks, how many routes the AI looked at, and the AI summary with the findings behind each line. |
| `ai-review` | 1.6 | Findings of the AI review on the Review tab: for each what was seen, what the visitor loses, a suggestion, and the pictures with a box round the place. A real review by a model of the fixture shop, never written by hand. Both AI pictures are taken in a window of 1024 x 640 at 1.4 times the size, so that their words can be read on the site. |
| `report-compare` | 1.6 | The Compare tab of a run that passes after a failing run because less is checked, on the fixture shop (a route left out by `exclude`, a flow expectation removed, a transfer budget removed), from the "Compared with" heading down: the headline, the lists "Checked less" and "Judged more softly", and the problems that are not fixed and no longer fail. |
| `report-setup` | 1.6 | The Overview block "How this run was set up", with the list of all settings open under it: the config file, the command, the four named screen sizes, the findings ignored, the settings changed, the commit, and the settings with the changed one first. Fixture shop only: no real path, no key. |
| `report-ignore` | 1.6 | The Findings tab filtered to one page: a card that shows that page first, the fold "Also on N other pages", and the bar "Findings to ignore" with a reason and the command to copy. |
| `cli-compare` | 1.45 | A dark terminal with the whole output of `npx smokejumper compare` for the two runs of `report-compare`: the headline, checked less, judged more softly, the problems not fixed, the spec lines taken out, the settings that differ and the `report:` line. |

## Until a src is set

A capture with no `src` is not a hole and not a broken image. The frame keeps its ratio, so nothing moves when the file arrives. It shows a card: a thin strip of the site's fire-line tape along the top edge, the name of what will be shown (`card.title`, large), and one true line about it (`card.caption`, small mono). It has no `<img>`, so there is no alt text to read twice. Set `src` and the card goes.

Alt text for each id is in `content.ts` next to its `src`; update it if the real frame shows something different.
