import { defineConfig } from 'smokejumper';

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3100',
  framework: 'nextjs-app',
  runsDir: process.env.SMOKEJUMPER_RUNS_DIR ?? '.smokejumper/runs',
  // not the default screens: `manifest.json` names the widths each planted bug is found at, and `eval` scores exactly those (D411)
  viewports: [375, 768, 1440],
  // `eval` counts a planted bug only when its finding fails the run, and accessibility findings do that only with this (D408)
  checks: { a11y: { gate: true } },
  model: { baseURL: process.env.SMOKEJUMPER_MODEL_BASE_URL ?? 'https://api.anthropic.com/v1' },
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
});
