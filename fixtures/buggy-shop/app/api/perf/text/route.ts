import { noise } from '@/lib/perf-payload';

export const dynamic = 'force-dynamic';

const KB = 1024;
const JSON_OVERHEAD_BYTES = '{"filler":""}'.length;

// Planted bug with `?raw=1`: 20 KB of JSON that Next does not compress (`no-transform` makes its compression skip it).
// Without `raw` the same body is gzipped, which is the trap.
export function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get('raw') === '1';
  const body = JSON.stringify({ filler: noise(20 * KB - JSON_OVERHEAD_BYTES, 3) });
  return new Response(body, {
    headers: { 'content-type': 'application/json', ...(raw ? { 'cache-control': 'no-transform' } : {}) },
  });
}
