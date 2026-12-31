// A provider with a key in front of Ollama: 401 without the right key. Logs one line per request, never the key.
import http from 'node:http';
const [port, upstream] = [Number(process.argv[2]), process.argv[3] ?? '11434'];
const want = `Bearer ${process.env.GATE_KEY}`;
http.createServer((req, res) => {
  const ok = Boolean(process.env.GATE_KEY) && req.headers.authorization === want;
  const start = Date.now();
  if (!ok) { console.log(`401 ${req.method} ${req.url}`); res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"invalid key"}}'); return; }
  const { authorization, host, ...headers } = req.headers;
  const up = http.request({ host: '127.0.0.1', port: Number(upstream), path: req.url, method: req.method, headers }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
    r.on('end', () => console.log(`${r.statusCode} ${req.method} ${req.url} ${Date.now() - start} ms`));
  });
  up.on('error', (e) => { console.log(`502 ${e.code}`); res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(port, '127.0.0.1');
