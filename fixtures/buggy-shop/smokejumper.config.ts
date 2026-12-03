import { defineConfig } from 'smokejumper';

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3100',
  framework: 'nextjs-app',
  model: { baseURL: process.env.SMOKEJUMPER_MODEL_BASE_URL ?? 'https://api.anthropic.com/v1' },
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
});
