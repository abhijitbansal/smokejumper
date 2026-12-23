---
'smokejumper': minor
---

- The review pack and the analysis pack are much shorter on a page with many findings: one line per check and rule with a count and two examples, and a call that is made on every route is listed once. A page text that was cut says so.
- The analysis pack says how long the server took to answer, now and in the compare run, beside each slow-page flag, and names the compare run's request logs.
- `review --ingest` and `analyze --ingest` say what they attached, and the hint about spec proposals appears only when the answer updates specs.
- Full-page screenshots show more: the page is scrolled first, so lazy pictures and content that appears on scroll are in them. At the narrowest and the widest width a long page also gets its first three slices, at a size that stays readable. A page that scrolls inside a box instead of as a whole gets its slices from that box. The scroll adds about 2.5 seconds to each page on a long page, and is left out near the end of the run's time limit.
- A page that moves to another address while it is pictured keeps no full-page picture and no page text, and a picture is at most 4,000 pixels wide.
- `review` also writes a visual pass, a second job that looks at the pictures only and asks ten questions about each page on a phone and on a wide screen, nine with one width (`--no-visual` leaves it out). Each of its findings says what a visitor loses. `review --ingest` can be given several answer files and merges them; it refuses the same finding twice. With one answer file, two findings with the same title are both kept and the later one is numbered.
- A new review pack removes the visual answer of the one before it, and the visual pass names its pictures from the run folder, so the file holds no folder name of your machine.
- When your agent judges a spec's invariants, it now sees the page at the narrowest width of the run as well as the widest, and a rule passes only when it holds in both.
- The skill no longer treats a site as a test site because its address ends in `.dev`, and it now asks before it reviews a `*.vercel.app`, `*.netlify.app`, `*.pages.dev` or `*.workers.dev` address. It runs the visual pass on its own, and runs more than one browser at a time only when you allow it.
