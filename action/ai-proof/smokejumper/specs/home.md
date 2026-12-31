---
route: /
purpose: Let a visitor keep an umbrella until they come to the shop.
flows:
  - id: keep-one
    steps:
      - Ask the shop to hold an umbrella for you
    expect: shows "One umbrella is kept for you."
invariants:
  - The page says how many umbrellas are in stock.
status: approved
---
