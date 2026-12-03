import { defineConfig } from 'smokejumper';

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3100',
  framework: 'nextjs-app',
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
});
