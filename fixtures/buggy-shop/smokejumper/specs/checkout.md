---
route: /checkout
purpose: Let a shopper review the order, enter shipping details and place the order.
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
---
