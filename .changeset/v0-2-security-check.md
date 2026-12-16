---
'smokejumper': minor
---

- New `security` check: seven passive, advisory rules (`secret-in-url`, `secret-in-page`, `mixed-content`, `cookie-flags`, `missing-headers`, `open-cors`, `server-disclosure`). It never gates.
- Secret shapes (private key blocks, AWS, GitHub, Stripe live, Slack, Google keys, JWTs), percent-encoded ones included, are masked in the reports, the request logs and the CLI's progress and warning lines, whichever check quotes them. Screenshots and traces are not masked.
- Config `checks.security` switches the check or single rules off; a spec's `checks.security.ignore` suppresses by rule and subject.
- `report.json`: `findings[].source` gains `security`; `schemaVersion` stays 1.
