---
"smokejumper": patch
---

- The accessibility check no longer gives up after 15 seconds. On a slow machine such as a CI runner a page of thousands of elements can take longer, and the run then ended with exit code 3, which fails a job whose gate is on. The check is now bounded like every other one: as long as the page answers, it is waited for (D691).
- The skill is loaded when a user asks an agent to set up CI: its description did not name CI. Its CI guide says what to do about a job that ends with 3.
- The site has a CI page: how to set up GitHub Actions with the skill and without it.
