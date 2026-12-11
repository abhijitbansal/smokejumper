import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const FORBIDDEN = '<!doctype html><html lang="en"><head><title>Forbidden</title></head><body><main><h1>Forbidden</h1><p>Sign in as an admin to open this page.</p></main></body></html>';
// What a static host answers for a file it does not have: 200 and the app shell, not an image.
const NOT_AN_IMAGE = '<!doctype html><html lang="en"><head><title>Fieldnotes</title></head><body><div id="root"></div></body></html>';

/**
 * The server side of the held-out app, for `vite preview` only. The origins of the two backends that
 * scripts/eval.ts starts on free ports arrive in the environment, and the boot data is what a server would
 * inline into the first page.
 */
function heldOutServer() {
  return {
    name: 'held-out-server',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://x').pathname;
        if (path === '/runtime-config.js') {
          const runtime = { apiOrigin: process.env.HELD_OUT_API_ORIGIN ?? '', thirdPartyOrigin: process.env.HELD_OUT_THIRD_PARTY_ORIGIN ?? '' };
          const boot = { reports: [{ id: 'r1', title: 'Soil samples, week 12' }, { id: 'r2', title: 'Trail survey, north ridge' }] };
          res.setHeader('content-type', 'text/javascript');
          res.end(`window.__RUNTIME__ = ${JSON.stringify(runtime)};\nwindow.__BOOT__ = ${JSON.stringify(boot)};\n`);
        } else if (path === '/api/status') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ready: false }));
        } else if (path === '/admin') {
          res.statusCode = 403;
          res.setHeader('content-type', 'text/html');
          res.end(FORBIDDEN);
        } else if (path === '/images/team-photo.png') {
          res.setHeader('content-type', 'text/html');
          res.end(NOT_AN_IMAGE);
        } else {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), heldOutServer()],
});
