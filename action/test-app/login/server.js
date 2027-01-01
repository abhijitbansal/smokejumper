// An app whose pages are all behind a login, for two cases of the `action` job of ci.yml (0.10.0). The account is invented and opens
// nothing but this app, so it is written here in the open, as in ci.yml.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const EMAIL = 'ci@example.test';
const PASSWORD = 'not-a-secret-1';
const SESSION = `session=${randomUUID()}`;
const port = Number(process.env.PORT ?? 3000);

const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="data:,">
</head>
<body>
<main>
<h1>${title}</h1>
${body}
</main>
</body>
</html>
`;

const LOGIN = page(
  'Sign in',
  `<form method="post" action="/session">
<p><label>Email <input name="email" type="email" autocomplete="username" required></label></p>
<p><label>Password <input name="password" type="password" autocomplete="current-password" required></label></p>
<p><button>Sign in</button></p>
</form>`,
);
const PAGES = {
  '/': page('Your orders', '<p>One order is on its way.</p><p><a href="/account">Your account</a></p>'),
  '/account': page('Your account', `<p>You are signed in as ${EMAIL}.</p><p><a href="/">Your orders</a></p>`),
};

async function signIn(request, response) {
  let text = '';
  for await (const chunk of request) text += chunk;
  const form = new URLSearchParams(text);
  const known = form.get('email') === EMAIL && form.get('password') === PASSWORD;
  response.writeHead(303, known ? { location: '/', 'set-cookie': `${SESSION}; Path=/; HttpOnly; SameSite=Lax` } : { location: '/login' }).end();
}

createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  if (path === '/session' && request.method === 'POST') return void signIn(request, response);
  const signedIn = (request.headers.cookie ?? '').split('; ').includes(SESSION);
  if (path !== '/login' && !signedIn) return void response.writeHead(302, { location: '/login' }).end();
  const html = path === '/login' ? LOGIN : PAGES[path];
  response.writeHead(html === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(html ?? page('Not found', '<p><a href="/">Your orders</a></p>'));
}).listen(port, '127.0.0.1');
