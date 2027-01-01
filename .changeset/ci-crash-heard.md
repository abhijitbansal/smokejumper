---
'smokejumper': patch
---

- `smokejumper ci` always says when your app ended while it was tested, with the last lines it printed. The message was lost when the app died just before the job stopped it, when a command such as `npm start` was still ending after it, and when the app ended with exit code 0 (#37).
