import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// base './' keeps every asset path relative, so the build works on GitHub Pages
// under /smokejumper/ (D359) and from any other folder or sub-path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'es2022', chunkSizeWarningLimit: 800 },
});
