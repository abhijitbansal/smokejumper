import { defineConfig } from 'smokejumper';

// Written the way an app owner would write it: nothing here is tuned to the held-out bugs. The API origin
// comes from the environment because scripts/eval.ts starts it on a free port. The accessibility gate is on
// because `eval` counts a planted bug only when its finding fails the run (D408); an owner who wants that sets it too.
const apiOrigin = process.env.HELD_OUT_API_ORIGIN;

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173',
  framework: 'vite',
  runsDir: process.env.SMOKEJUMPER_RUNS_DIR ?? '.smokejumper/runs',
  // not the default screens: `manifest.json` names the widths each planted bug is found at, and `eval` scores exactly those (D411)
  viewports: [375, 768, 1440],
  ...(apiOrigin ? { apiOrigins: [apiOrigin] } : {}),
  checks: { a11y: { gate: true } },
});
