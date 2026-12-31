import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// base './' keeps every asset path relative, so the build works on GitHub Pages
// under /smokejumper/ (D375) and from any other folder or sub-path.
// Five pages: the scroll site (index.html), the Try it how-to (try.html), CI (ci.html), How it works (how.html) and the
// Changelog (changelog.html). All are
// built into dist/; scripts/prerender-try.mjs then writes the text of the last four into the files.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rollupOptions: { input: { main: 'index.html', try: 'try.html', ci: 'ci.html', how: 'how.html', log: 'changelog.html' } },
  },
});
