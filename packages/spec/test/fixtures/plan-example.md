---
route: /checkout
url: /checkout?cart=fixture-3-items
purpose: Let a signed-in user review the cart, enter shipping, and place an order.
auth: user            # named auth state from config
viewports: [375, 768, 1440]
sources:              # optional manual hints for the impact map
  - src/app/checkout/**
  - src/components/cart/**
flows:
  - id: place-order
    steps:
      - Fill shipping address with fixture data
      - Select standard shipping
      - Click Place order
    expect: Order confirmation page shows an order number
invariants:
  - Order total equals sum of line items plus shipping
  - Place order button is disabled until the form is valid
checks:
  overflow: { ignore: [".order-summary-table"] }
  duplicate-requests: { allow: ["GET /api/cart/poll"] }
  console: { ignore: ["/ResizeObserver loop/"] }
status: approved      # draft | approved; only approved specs gate CI
---

Notes for the model: the coupon field is intentionally hidden for guests.
