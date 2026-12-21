import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const pages = { '/': 'index.html', '/contact': 'contact.html' };
const port = Number(process.env.PORT ?? 4310);
createServer(async (req, res) => {
  const page = pages[new URL(req.url, 'http://localhost').pathname];
  if (!page) {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html lang="en"><title>Not found</title><h1>Not found</h1></html>');
    return;
  }
  const body = await readFile(new URL(`public/${page}`, import.meta.url));
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
