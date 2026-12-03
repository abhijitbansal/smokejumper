---
route: /orders
purpose: Show the signed-in shopper their past orders.
checks:
  failed-requests:
    allow:
      - pattern: GET /api/orders 401
        reason: Guests are not signed in, so the orders API answers 401 on purpose.
status: approved
---
