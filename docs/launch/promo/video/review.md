# Review notes for the 0.3.0 videos

Checked from the contact sheets (one PNG per shot, one strip per cut, every shot including the statement-only ones) and from frames cut every 2 s from the final MP4 files. The sound was not listened to by anyone: only measured loudness and cue counts are known.

## Teaser (87.3 s, 22 shots)

Shots as a stranger sees them: a card says the agent is "done"; a card asks if anyone opened the checkout on a phone; a phone picture zooms to the checkout total; the report's routes row shows the three widths; a list of three ways in; a card says code decides, with a large 0 for model calls in the verdict; the terminal summary box shows FAIL exit 1; a card names the first fix, a checkout field with no label; the evidence card of that field; a card on agents; a flood card marks NEW IN 0.3.0; the live progress clip with the 0.3.0 banner; the rebuilt report's verdict; a signed-in crawl command with its real output; the AI review text; the shipping-total finding; "advice only"; the slow-pages box with a circle; the spec file with from marks; a flood card COMING IN 0.4.0; "Planned. Not built yet."; the end card with the install line.

Fixed in this pass:

- P1 · 25 s · exit · the picture held still 4.1 s -> the shot now uses a crop of the summary box that fills the frame, a zoom on the top and a circle on FAIL, and a new statement shot `fix` follows it; the long still is gone (the review reports no still-picture finding).
- P2 · 41 s and 49 s · terminal, safe · small hero text -> the terminal clip is re-cropped so the banner line stays visible and the caption card is dropped; the `safe` title is shorter and the command is `$APP_URL`, so the code text is large; the output is copied from a real signed-in crawl run with `--verbose`.
- P2 · 23 s · gate · empty right side -> now a `number` shot: a large 0 with "model calls in the verdict". The right side of the frame is still empty by design.
- P2 · slow and specs · the picture held still more than 3 s -> a highlight on the first spoken word of each shot, before the circle.
- P2 · all framed screen shots · the "NEW IN 0.3.0" chip overlapped the window dots and the lower-third supers broke the hero ratio -> the supers are removed from framed screens; only the `terminal` clip shot keeps the chip, because the clip has no window frame.

Left as they are:

- the poster look draws a zoomed still in a fixed frame, so small report text stays small (pages, slow, specs, evidence, caught).
- window chrome disappears while a still is zoomed.
- some zoomed report strips cut the last lines at the bottom edge (caught, review).

## Walkthrough (173.9 s, 32 shots)

Same story with the tour added: pages, modes, the check list (six items, one per beat), the CLI verdict with the first fix, evidence, sign-in, agents; then the 0.3.0 segment (progress clip, rebuilt report, routes card, slow rule, signed-in crawl, AI review and the shipping-total finding, advice-only card, spec marks, spec refresh stamp, run log list); then the 0.4.0 cards (kept, planned list, "noisy" question) and the end card.

Fixed in this pass:

- P1 · exit · same fix as the teaser (crop, zoom, circle on "verdict", then the `fix` statement shot).
- P2 · terminal, safe · same fix as the teaser; the clip cut is 6 s.
- P2 · gate · same `number` shot as the teaser.
- P2 · kept · it was half empty and drew a blank rectangle -> now a `timeline` shot: Today, "Every run is kept"; 0.4.0, "Every past run's performance, compared". It says "Planned. Not built yet." and claims nothing beyond `docs/superpowers/specs/2026-12-19-v0.4-notes.md`.
- P2 · looks-fine · split into `looks-fine` and `total` so the zoom on the total gets its own shot.
- P2 · framed screen shots · supers removed, as in the teaser.

Removed during review: a hairline legend zoom (report), a black underline that covered the text (review), a legend zoom too small to read (specs), claims without a source ("routes with a problem come first", "since Tuesday"), the `compare` shot (it drew a choice tag and a blank rectangle).

## Delivery lines

- weakest shot: the zoomed report strips in the poster look (`caught`, `review`, `evidence`) hold a small still in a large frame; the text is readable only while a circle points at it.
- measured: both films render with no review findings (teaser 2619 frames, walkthrough 5216 frames); loudness and true peak come from the render report; the voice and music levels per 0.5 s window are in the audio check of the wrap-up report.
- looked at: every shot sheet, every cut strip, and a frame every 2 s of both films and of `site/public/captures/cli-run.mp4`, for paths, user names and host names (only `/private/tmp/demo/buggy-shop` appears).
- not checked: the sound (nobody listened); text inside a picture or clip beyond what the contact sheets show; motion between the sampled frames; taste.
- intake: skipped (the dispatch prompt settled it); values used: mode viral (teaser) and pro (walkthrough), look poster, format 16:9, length 90 s and 3 min, assets real captures, voice on (af_heart), music pulse, sound on, ask npm i -D smokejumper
- storyboard: skipped (a workflow run cannot ask the owner; the storylines are in the working notes)
- audio: voice Kokoro-82M (Apache-2.0), music bed pulse (synthesised on the machine), cues synthesised
