// Writes the text of the Try it page into dist/try.html, so every step and command reads with scripts off.
// Run after `vite build` (npm run build does it). The page then wakes up with hydrateRoot in src/try-main.tsx.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'dist', 'try.html');
const marker = '<div id="root"></div>';

const server = await createServer({
  root,
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null },
});
try {
  const { TryApp } = await server.ssrLoadModule('/src/try/TryApp.tsx');
  const html = renderToString(createElement(TryApp));
  const page = readFileSync(target, 'utf8');
  if (!page.includes(marker)) throw new Error(`dist/try.html has no ${marker}: was it already prerendered?`);
  writeFileSync(target, page.replace(marker, () => `<div id="root">${html}</div>`));
  console.log(`prerendered dist/try.html (${html.length} characters of markup)`);
} finally {
  await server.close();
}
