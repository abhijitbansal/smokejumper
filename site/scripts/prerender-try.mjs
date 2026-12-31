// Writes the text of the Try it, CI, How it works and Changelog pages into their files in dist/, so every step and
// command reads with scripts off. Run after `vite build` (npm run build does it). Each page then wakes up with
// hydrateRoot in its own src/*-main.tsx. (The file keeps its name: npm scripts and docs call it.)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const marker = '<div id="root"></div>';
const pages = [
  { file: 'try.html', module: '/src/try/TryApp.tsx', app: 'TryApp' },
  { file: 'ci.html', module: '/src/ci/CiApp.tsx', app: 'CiApp' },
  { file: 'how.html', module: '/src/how/HowApp.tsx', app: 'HowApp' },
  { file: 'changelog.html', module: '/src/changelog/ChangelogApp.tsx', app: 'ChangelogApp' },
];

const server = await createServer({
  root,
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null },
});
try {
  for (const { file, module, app } of pages) {
    const loaded = await server.ssrLoadModule(module);
    const html = renderToString(createElement(loaded[app]));
    const target = join(root, 'dist', file);
    const page = readFileSync(target, 'utf8');
    if (!page.includes(marker)) throw new Error(`dist/${file} has no ${marker}: was it already prerendered?`);
    writeFileSync(target, page.replace(marker, () => `<div id="root">${html}</div>`));
    console.log(`prerendered dist/${file} (${html.length} characters of markup)`);
  }
} finally {
  await server.close();
}
