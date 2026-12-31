// A server for a folder of plain files (`ci.app.serve`, D679). It answers as GitHub Pages does, so a check reports what the published
// site has: `/about` finds about.html, a folder its index.html, an unknown path 404.html with status 404, and text goes out with
// gzip. It listens on this machine only and hands out regular files whose real path is inside the folder, and no dot files.
import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.wasm': 'application/wasm',
};
const UNKNOWN_TYPE = 'application/octet-stream';
const COMPRESSED = /^(?:text\/|application\/(?:json|xml|manifest\+json|wasm)|image\/svg)/;

interface Site {
  /** the real path of the folder */
  root: string;
  /** where the site is mounted: `/`, or `/name/` */
  mount: string;
}

type Found = { kind: 'file'; file: string; size: number } | { kind: 'folder' } | { kind: 'none' };

/** The parts of a decoded path below the folder; null for one that names no file of the site, such as `..`, a dot file or a NUL. */
function partsOf(path: string): string[] | null {
  const parts = path.split('/');
  const isPlain = parts.every((part, i) => (part === '' ? i === parts.length - 1 : !part.startsWith('.') && !/[\0\\]/.test(part)));
  return isPlain ? parts.filter((part) => part !== '') : null;
}

/** What stands at `parts`, by its real path: a link that leads outside the folder is nothing. */
async function look({ root }: Site, parts: readonly string[]): Promise<Found> {
  try {
    const file = await realpath(join(root, ...parts));
    if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) return { kind: 'none' };
    // a link with a plain name to a dot file
    if (relative(root, file).split(sep).some((part) => part.startsWith('.'))) return { kind: 'none' };
    const info = await stat(file);
    if (info.isDirectory()) return { kind: 'folder' };
    return info.isFile() ? { kind: 'file', file, size: info.size } : { kind: 'none' };
  } catch {
    // not there, no right to read it, or a name too long for the disk: for a visitor it is all the same
    return { kind: 'none' };
  }
}

async function pageAt(site: Site, path: string): Promise<Found> {
  const parts = partsOf(path);
  if (parts === null) return { kind: 'none' };
  if (path === '' || path.endsWith('/')) {
    const index = await look(site, [...parts, 'index.html']);
    return index.kind === 'file' ? index : { kind: 'none' };
  }
  const exact = await look(site, parts);
  if (exact.kind === 'file') return exact;
  const page = await look(site, [...parts.slice(0, -1), `${parts.at(-1)}.html`]);
  return page.kind === 'file' ? page : exact;
}

type Range = { start: number; end: number } | 'unsatisfiable' | null;

/** The one part that a `Range` header asks for; null for none, and for a form that this server ignores, as it may. */
function rangeOf(header: string | undefined, size: number): Range {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (asked === null || (asked[1] === '' && asked[2] === '')) return null;
  const [from, to] = [asked[1] as string, asked[2] as string];
  const start = from === '' ? Math.max(0, size - Number(to)) : Number(from);
  const end = from === '' || to === '' ? size - 1 : Math.min(Number(to), size - 1);
  return start > end ? 'unsatisfiable' : { start, end };
}

const say = (res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers }).end(text);
};

async function send(req: IncomingMessage, res: ServerResponse, found: Extract<Found, { kind: 'file' }>, status: number): Promise<void> {
  const type = TYPES[extname(found.file).toLowerCase()] ?? UNKNOWN_TYPE;
  const headers: Record<string, string | number> = { 'content-type': type, 'cache-control': 'max-age=600', 'accept-ranges': 'bytes' };
  const range = status === 200 ? rangeOf(req.headers.range, found.size) : null;
  if (range === 'unsatisfiable') return void res.writeHead(416, { ...headers, 'content-range': `bytes */${found.size}` }).end();
  const isGzip = range === null && COMPRESSED.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
  if (isGzip) {
    const bytes = gzipSync(await readFile(found.file));
    res.writeHead(status, { ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': bytes.length });
    return void res.end(req.method === 'HEAD' ? undefined : bytes);
  }
  const part = range === null ? {} : { 'content-range': `bytes ${range.start}-${range.end}/${found.size}` };
  res.writeHead(range === null ? status : 206, { ...headers, ...part, 'content-length': range === null ? found.size : range.end - range.start + 1 });
  if (req.method === 'HEAD') return void res.end();
  await pipeline(createReadStream(found.file, range ?? {}), res);
}

async function notFound(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  const page = await look(site, ['404.html']);
  if (page.kind === 'file') return send(req, res, page, 404);
  say(res, 404, 'Not found\n');
}

async function answer(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return say(res, 405, 'Method not allowed\n', { allow: 'GET, HEAD' });
  const [raw = '/', ...query] = (req.url ?? '/').split('?');
  const search = query.length === 0 ? '' : `?${query.join('?')}`;
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return say(res, 400, 'Bad request\n');
  }
  if (`${path}/` === site.mount) return void res.writeHead(301, { location: `${raw}/${search}` }).end();
  if (!path.startsWith(site.mount)) return notFound(req, res, site);
  const found = await pageAt(site, path.slice(site.mount.length));
  if (found.kind === 'file') return send(req, res, found, 200);
  if (found.kind === 'folder') return void res.writeHead(301, { location: `${raw}/${search}` }).end();
  return notFound(req, res, site);
}

const SKIPPED = new Set(['node_modules']);

/** Whether the folder, or a folder in it, holds a page. It stops at the first. */
async function holdsPage(root: string): Promise<boolean> {
  const waiting = [root];
  for (let folder = waiting.shift(); folder !== undefined; folder = waiting.shift()) {
    const entries = await readdir(folder, { withFileTypes: true });
    if (entries.some((entry) => /\.html?$/i.test(entry.name) && !entry.name.startsWith('.') && !entry.isDirectory())) return true;
    waiting.push(...entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIPPED.has(e.name)).map((e) => join(folder as string, e.name)));
  }
  return false;
}

async function rootOf(folder: string): Promise<string> {
  const info = await stat(folder).catch(() => null);
  if (info === null) throw new Error(`ci.app.serve: there is no folder ${folder}. Build the site first, or correct the name`);
  if (!info.isDirectory()) throw new Error(`ci.app.serve: ${folder} is a file, not a folder`);
  if (!(await holdsPage(folder))) throw new Error(`ci.app.serve: ${folder} holds no .html file. Build the site first, or correct the name`);
  return realpath(folder);
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      const why = error.code === 'EADDRINUSE' ? `port ${port} is in use. Stop what uses it, or set another port in ci.app.url` : `could not listen on port ${port}: ${error.message}`;
      fail(new Error(`ci.app.serve: ${why}`));
    });
    server.listen(port, host, done);
  });
}

/** Serves `folder` at `url`, whose path is where the site is mounted. Port 0 takes a free one; the address it returns has the real port. */
export async function serveFolder({ folder, url }: { folder: string; url: string }): Promise<{ url: string; close(): Promise<void> }> {
  const at = new URL(url);
  const site: Site = { root: await rootOf(folder), mount: decodeURIComponent(at.pathname).replace(/\/*$/, '/') };
  const server = createServer((req, res) => {
    // a visitor who leaves in the middle of a file breaks the pipe, and a file can go between the look and the read
    answer(req, res, site).catch(() => (res.headersSent ? res.destroy() : say(res, 500, 'Could not read the file\n')));
  });
  await listen(server, at.port === '' ? 80 : Number(at.port), at.hostname === '[::1]' ? '::1' : '127.0.0.1');
  at.port = String((server.address() as AddressInfo).port);
  return {
    url: at.href,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
