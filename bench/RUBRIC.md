# Rubric, version 1

Fixed on 2026-12-22, before the first run. Every release is scored with it. The names of the sites are taken out, because this repository is public; no rule differs from the first text. What the rounds after it had to settle stands in `PROTOCOL.md`. Another rubric would be version 2, and then the old and the new total are both given.

Every figure of a settlement names the run or the command it came from. "Estimated" is said where it is not measured.

A "problem" is a set of findings with one groupKey. Labels, given against the live page or the run's own evidence:

- real: the defect exists as described and a site owner could act on it.
- trivial: true as measured, but a reasonable owner would not act on it.
- false: the defect does not exist, or the message or cause is wrong.
- unverified: could not be settled. Counted apart, never as real.

1. **Findings are true (30).** Gating problems: all labelled. Advisory: a sample of up to 10 problems per site, at least one per check that fired. 30 x (0.7 x gating precision + 0.3 x advisory precision). Precision = real / (real + trivial + false). Trivial counts against, and is shown apart from false.
2. **Real problems are found (20).** Baseline: each reviewer's blind list from plain screenshots, made before opening a report, and the published faults of a practice site on the pages crawled. Score = 20 x share of baseline problems that any part of the report names (code checks, AI review, anomalies). Problems outside the stated scope of the tool still count.
3. **AI review and anomalies add value (15).** Share of AI items that are real AND not already said by a code check (10), and anomalies that are real and explained (5).
   How a joined line counts was added on 2026-12-28, before any figure of 0.8.0 (D650): a report may put several small findings into one line. The reviewer labels each of them and is not told. The line is one item that adds no value, even when all in it are real; one that is false counts by itself. For part 2 each still counts as named. The total with every one of them counted by itself is always given beside.
4. **The report makes the next fix clear (15).** Reviewer judgment on five questions, 3 points each: verdict clear in 10 seconds; the first item is the right first item; each card says what to do; evidence is enough to act; volume is manageable.
5. **Runs finish and repeat (10).** 5: crawls end with exit 0 or 1 and no incomplete page. 5: same gating problems in crawl 1 and crawl 2 (Jaccard).
6. **Setup is easy (10).** 10 minus 1 to 3 for each obstacle a new user or agent hits, logged as it happens.

Bands: 85 and more, trust it as a gate on an unknown site; 70 to 84, useful with a person triaging; 50 to 69, promising, noisy; under 50, not ready for sites it was not tuned on.
