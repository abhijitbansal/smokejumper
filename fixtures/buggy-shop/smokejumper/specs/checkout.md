---
route: /checkout
purpose: Let a shopper review the order, enter shipping details and place the order.
summary: The shopper checks the cart lines and the total, fills in a shipping address and picks a shipping method. Placing the order shows a confirmation with the order number.
criticality: high
tags:
  - checkout
  - payments
flows:
  - id: place-order
    steps:
      - Fill shipping address with fixture data
      - Select Standard shipping
      - Click Place order
    expect: 'shows "Order #"'
invariants:
  - Order total equals sum of line items plus shipping
  - Place order button is present on the page
status: approved
reviewed:
  at: '2026-06-01'
  model: reference-model
---
