---
'smokejumper': minor
---

- The review pack and the analysis pack are much shorter on a page with many findings: one line per check and rule with a count and two examples, and a call that is made on every route is listed once. A page text that was cut says so.
- The analysis pack says how long the server took to answer, now and in the compare run, beside each slow-page flag, and names the compare run's request logs.
- `review --ingest` and `analyze --ingest` say what they attached, and the hint about spec proposals appears only when the answer updates specs.
- Full-page screenshots are complete: the page is scrolled first, so lazy pictures and content that appears on scroll are in them. A long page also gets its first three slices, at a size that stays readable.
- `review` also writes a visual pass, a second job that looks at the pictures only and asks ten questions about each page on a phone and on a wide screen (`--no-visual` leaves it out). `review --ingest` can be given several answer files and merges them; it refuses the same finding twice.
- When your agent judges a spec's invariants, it now sees the page at the narrowest width of the run as well as the widest, and a rule passes only when it holds in both.
- The skill no longer treats a site as a test site because its address ends in `.dev`, and it now asks before it reviews a `*.vercel.app`, `*.netlify.app`, `*.pages.dev` or `*.workers.dev` address. It runs the visual pass on its own, and runs more than one browser at a time only when you allow it.
