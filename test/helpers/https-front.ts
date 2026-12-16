import type { BrowserContext } from 'playwright';

/**
 * Serves `https://localhost:<port>` in `context` from the plain loopback server on that port, with no certificate: each
 * request is fetched from `http://127.0.0.1:<port>` and fulfilled with its status, body and headers. Register it after
 * `blockNonLoopback`: the route registered last runs first. It gives no TLS and no more of a secure context than
 * Chromium grants a fulfilled `https://localhost`.
 */
export async function frontHttps(context: BrowserContext, port: number): Promise<void> {
  await context.route(
    (url) => url.protocol === 'https:' && url.host === `localhost:${port}`,
    async (route) => {
      const { pathname, search } = new URL(route.request().url());
      // an intercepted request has no `sec-fetch-dest` yet; the server sends its document headers by it
      const asDocument = route.request().resourceType() === 'document' ? { 'sec-fetch-dest': 'document' } : {};
      const response = await route.fetch({
        url: `http://127.0.0.1:${port}${pathname}${search}`,
        maxRedirects: 0,
        headers: { ...route.request().headers(), ...asDocument },
      });
      const headers: Record<string, string> = {};
      for (const { name, value } of response.headersArray()) {
        const key = name.toLowerCase();
        // Playwright takes repeated Set-Cookie headers as one value with a line break between them
        const separator = key === 'set-cookie' ? '\n' : ', ';
        headers[key] = headers[key] === undefined ? value : `${headers[key]}${separator}${value}`;
      }
      await route.fulfill({ status: response.status(), headers, body: await response.body() });
    },
  );
}
