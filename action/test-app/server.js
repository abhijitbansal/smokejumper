// The app the `action` job of ci.yml runs the Action against (D614). With --planted-fault the stock request answers 500,
// which a run of the code checks must fail on; without it the run must pass.
import { createServer } from 'node:http';

const broken = process.argv.includes('--planted-fault');
const port = Number(process.env.PORT ?? 3000);

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Action test shop</title>
<link rel="icon" href="data:,">
</head>
<body>
<main>
<h1>Action test shop</h1>
<p id="stock">Loading the stock.</p>
</main>
<script type="module">
const line = document.querySelector('#stock');
const answer = await fetch('/api/stock');
line.textContent = answer.ok ? \`\${(await answer.json()).count} things in stock.\` : 'The stock is not known.';
</script>
</body>
</html>
`;

const answers = {
  '/': [200, 'text/html; charset=utf-8', PAGE],
  '/api/stock': broken ? [500, 'application/json', '{}'] : [200, 'application/json', '{"count":3}'],
};

createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  const [status, type, body] = answers[path] ?? [404, 'text/plain; charset=utf-8', 'not found'];
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(body);
}).listen(port, '127.0.0.1');
