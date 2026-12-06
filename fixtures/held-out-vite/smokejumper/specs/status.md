---
route: /status
purpose: Show whether the sync service is ready.
checks:
  duplicate-requests:
    allow:
      - pattern: GET /api/status
        reason: The page polls the sync service with exponential backoff (at once, then after 0.5 s, 1 s and 2 s) on purpose.
status: approved
---
