# smokejumper promo film: storylines

## Teaching check

1. The one thing: smokejumper drops into your app's preview, checks every page at phone, tablet and desktop widths, and fails the pull request with evidence, and code (not a model) decides.
2. The worked example: the planted-bug test shop (`fixtures/buggy-shop`): a product name clipped on a phone, a cart fetched twice, an email field with no label, a dead blog link.
3. The picture that shows the idea: the `code` run shot (one command, the real FAIL output) and the `diagram` of diff to impact map to code checks to PR comment.
4. Left out: the action cache internals, the review findings, test counts, model prices.
5. A question the viewer can answer after: "What decides pass or fail in smokejumper?" (Code checks. The model only drafts and advises.)

## Storyline A: problem first (picked)

- First two seconds: `statement`, "Your pull request passed. Your *mobile* checkout did not."
- Worked example: the test shop run.
- Arc: hook, what it is, the checks, one command and its FAIL output, the eval number, how a PR run works, code decides vs model advises, three ways to run it, what is next, the ask.
- Ask: on npm soon, Apache-2.0.

## Storyline B: number first

- First two seconds: `number`, "Seven bugs planted. Seven found."
- Worked example: the eval against the test shop, bug by bug.
- Arc: number, list of the seven bugs, traps it ignored, zero model calls, diagram, ask.
- Ask: try it on your own URL.

## Storyline C: terminal first

- First two seconds: `code` run shot, "One command. No config. No API key."
- Worked example: a crawl of a running app.
- Arc: command, output, report screenshot, PR comment, roadmap, ask.
- Ask: `npx smokejumper crawl <your-url>`.

Picked A: the LinkedIn audience is web developers who know the pain of a green CI and a broken phone layout; the hook names that pain before the product. B's number is strong but is the tool grading its own homework; it appears as one shot inside A. C needs a published package to be honest about `npx`.
