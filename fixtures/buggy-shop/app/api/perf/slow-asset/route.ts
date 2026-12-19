export const dynamic = 'force-dynamic';

// Above the 10 s fail limit of `slow-request` and `slow-load` (the 12 s of `/perf/slow-load` must not be clamped to it).
const MAX_MS = 15_000;

// A 1x1 PNG, under 100 bytes: the delay is the planted bug, not the size of the file.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// Answers the pixel after `ms` milliseconds (clamped to 15 s): 12,000 and 7,000 are the planted slow images, 3,000 is the
// trap. The headers are the ones of the assets of `/perf/ok` (`perf-assets/[name]`), so no caching or type rule fires.
export async function GET(request: Request) {
  const asked = Number(new URL(request.url).searchParams.get('ms'));
  const ms = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), MAX_MS) : 0;
  await new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
  return new Response(new Uint8Array(PIXEL), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600, no-transform' } });
}
