# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Developer triaging a run** (confirmed, equal weight): opens `report.html` from a CI artifact or a local `.smokejumper/runs/...` folder after a run. Job: find what broke, on which route and viewport width, how severe it is, and the evidence (screenshot, failed requests, console errors).
- **Lead scanning health** (confirmed, equal weight): skims a run for overall health, performance advice and anomalies rather than single bugs.
- Coding agents (Claude Code, Codex, Cursor) read `report.json`, `summary.md` and the review and analysis packs, not the HTML. The HTML is for people.

## Product Purpose

smokejumper is a QA agent for web apps, shipped as a CLI (`npx smokejumper`) and an agent skill. It opens each page in headless Chromium at phone, tablet and desktop widths and runs code checks (console errors, failed requests, broken links, a11y, visual and other checks) that decide pass or fail with no model. Advisory performance and security audits, optional Lighthouse, and an agent-driven anomaly analysis never fail a run. Success: a person sees why a run is red, or that it is green, in seconds, and can reach the evidence in one step.

## Positioning

Deterministic code checks gate; a model is only a fallback or an advisor working through the user's own coding agent. Specs are short per-route intents (`purpose`) selected from the git diff, not scripted test steps.

## Operating Context

- Runs locally (`smokejumper run`, `crawl`, `baseline`) and in CI (a GitHub Action is planned). Each run writes `report.json`, `report.html`, `junit.xml`, `summary.md`, `screenshots/`, `snapshots/`, `requests/`, `traces/` into one run folder, optionally grouped under a run name.
- `report.html` is opened from disk (`file://`) or from a downloaded artifact folder. No server, no network.

## Capabilities and Constraints

- `report.html` is one generated file (`packages/report/src/html.ts`, a TypeScript string builder; pure function of the `Report` object). It sits next to its run folder; relative links reach screenshots, traces and request logs.
- No network at view time: no CDN fonts, scripts or images. Inline CSS and a small inline vanilla script only (owner decision 2026-12-14); without script every section shows stacked.
- Everything from a tested page is untrusted text and is escaped; URLs are already redacted (`redactText`) in the report.
- Report data available: verdict and exit code, findings (source check, severity, rule, route, viewport, evidence, grouped by `groupKey`, suppressed and advisory flags), pages (route, viewport, status, screenshots incl. full page, request log path, vitals), perf findings and budgets, Lighthouse scores and opportunities, plan drafts, review answers, analyze anomalies, run name and command.
- Terminology: run, route, spec, page pass, viewport (phone/tablet/desktop), finding, check, severity, gating vs advisory, suppressed, baseline, anomaly.

## Brand Commitments

- Name: `smokejumper`, always lowercase.
- No logo, palette or type identity exists yet. The report sets a quiet, professional tool identity (wordmark and accent) that a later site and docs can reuse (owner decision 2026-12-14).
- Voice: plain, short, factual; no marketing claims.

## Evidence on Hand

- Real runs: `fixtures/buggy-shop` (Next.js, planted bugs) and `fixtures/held-out-vite` produce real reports via `npx -y pnpm@12.23.0 eval`.
- No testimonials, users or benchmarks exist; do not invent any.

## Product Principles

1. Why red, in seconds: the verdict and the gating findings lead; advisory data never looks like a failure.
2. Evidence one step away: every finding reaches its screenshot, request log or trace in one click.
3. Honest data: missing data shows as missing, never as zero.
4. Works anywhere offline: one file, no network, readable without script.

## Accessibility & Inclusion

Best effort (owner decision 2026-12-14): keyboard-usable tabs and filters, visible focus, readable contrast in light and dark, reduced motion respected. No formal WCAG target.
