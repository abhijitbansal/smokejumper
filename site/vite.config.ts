import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// base './' keeps every asset path relative, so the build works on GitHub Pages
// under /smokejumper/ (D375) and from any other folder or sub-path.
// Two pages: the scroll site (index.html) and the Try it how-to (try.html). Both are built
// into dist/; scripts/prerender-try.mjs then writes the text of try.html into the file.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rollupOptions: { input: { main: 'index.html', try: 'try.html' } },
  },
});
