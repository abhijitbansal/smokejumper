# smokejumper promo film: storylines

## Teaching check
1. One thing: one command opens every page of your app and tells you what broke, by code, with evidence.
2. Worked example: the buggy-shop run `promo/20261216-104712-9332` (FAIL, 9 gating, 107 page passes, 29 findings, 9 of them from the new security check).
3. Picture shows the idea: the report's verdict box over the gating list (`screen`).
4. Left out: flows and the action cache, the judge, baselines, Lighthouse, named runs, the GitHub Action (unreleased), install internals.
5. Viewer can answer: "What does smokejumper do, how do I start, and what do I get back?"

## A. One command, then the answer (picked)
- Open: statement "Every change can break a page nobody opened."
- Arc: hook, the crawl command, how it works (crawl, widths, checks, report), what the checks catch, code decides, the report (verdict, routes), specs, diff-aware runs, sign-in from Chrome, the security check, the agent skill, install, end.
- Ask: `npm i -D smokejumper`.

## B. Report first
- Open: the FAIL verdict.
- Arc: the report tab by tab, then how to get one.
- Rejected: the 0.2 walkthrough already tells this; a stranger does not yet know what made the report.

## C. Agent first
- Open: "Your coding agent can test its own change."
- Arc: skill, then the CLI under it.
- Rejected: hides that the CLI works alone, with no model and no agent.

Picked A: it answers "what is it" in the first ten seconds and reaches the report by the middle.
