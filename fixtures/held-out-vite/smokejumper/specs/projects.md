---
route: /projects
purpose: List the projects and say whether sample kits are in stock.
checks:
  broken-links:
    ignore:
      - pattern: /admin
        reason: The admin console answers 403 to anyone who is not signed in as an admin, on purpose.
status: approved
---
