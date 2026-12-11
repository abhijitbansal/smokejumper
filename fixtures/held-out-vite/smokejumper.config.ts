import { defineConfig } from 'smokejumper';

// Written the way an app owner would write it: nothing here is tuned to the held-out bugs. The API origin
// comes from the environment because scripts/eval.ts starts it on a free port.
const apiOrigin = process.env.HELD_OUT_API_ORIGIN;

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173',
  framework: 'vite',
  runsDir: process.env.SMOKEJUMPER_RUNS_DIR ?? '.smokejumper/runs',
  ...(apiOrigin ? { apiOrigins: [apiOrigin] } : {}),
});
