import { bmp, deadCode, noise } from '@/lib/perf-payload';

export const dynamic = 'force-dynamic';

const KB = 1024;
const CSS_RULES = 1000;
const CSS_CLASS_CHARS = 48;
const CACHED = 'public, max-age=3600';

function answer(body: BodyInit, contentType: string, cacheControl: string): Response {
  return new Response(body, { headers: { 'content-type': contentType, 'cache-control': cacheControl } });
}

/** About 60 KB of rules with noise class names: gzip leaves about 40 KB, over the 20 KB floor of `render-blocking`. */
function blockingCss(): string {
  const names = noise(CSS_RULES * CSS_CLASS_CHARS, 4).replaceAll('+', 'p').replaceAll('/', 's');
  const rules: string[] = [];
  for (let i = 0; i < CSS_RULES; i++) rules.push(`.c${names.slice(i * CSS_CLASS_CHARS, (i + 1) * CSS_CLASS_CHARS)}{margin:0}\n`);
  return rules.join('');
}

// The planted files and their near misses of the perf pages. Anything else is a 404.
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  switch (name) {
    case 'photo.bmp':
      return answer(new Uint8Array(bmp(400, 300, 1)), 'image/bmp', `${CACHED}, no-transform`);
    case 'badge.bmp':
      return answer(new Uint8Array(bmp(40, 30, 2)), 'image/bmp', 'no-store');
    case 'big.js':
      return answer(`window.__perfBig = "${noise(600 * KB, 5)}";`, 'text/javascript; charset=utf-8', CACHED);
    case 'small.js':
      return answer('window.__perfSmall = 1;', 'text/javascript; charset=utf-8', CACHED);
    case 'unused.js':
      return answer(deadCode(700 * KB), 'text/javascript; charset=utf-8', CACHED);
    case 'blocking.css':
      return answer(blockingCss(), 'text/css; charset=utf-8', CACHED);
    default:
      return new Response('Not found', { status: 404 });
  }
}
