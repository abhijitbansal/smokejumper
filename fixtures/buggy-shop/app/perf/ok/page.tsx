import { FetchOnMount } from '../fetch-on-mount';

// The near misses of every perf rule on one page; none of them is a bug (traps `trap-perf-*`):
// - an image at its natural size above the fold (`oversized-image`, `lazy-offscreen`);
// - the same image 4,000 px down with `loading="lazy"` (`lazy-offscreen`);
// - a gzipped JSON answer and an instant API call (`uncompressed-text`, `slow-api`);
// - a small cached script and an SVG with a cache policy (`no-cache-static`, `large-js`);
// - the layout's 907-byte blocking stylesheet (`render-blocking`) and Next's 229 KB script at 67 percent unused (`unused-js`);
// - a page well under its transfer budget (`heavy-page`, `budget-transfer`).
export default function PerfOk() {
  return (
    <>
      <h1>Near misses that are fine</h1>
      <img src="/perf-assets/photo.bmp" alt="Sample photo" width={400} height={300} style={{ maxWidth: '100%', height: 'auto' }} />
      <img src="/images/lamp.svg" alt="Lamp" width={80} height={80} style={{ maxWidth: '100%', height: 'auto' }} />
      <FetchOnMount urls={['/api/perf/text', '/api/perf/slow?ms=0']} />
      <script async src="/perf-assets/small.js" />
      <div aria-hidden="true" style={{ height: 4000 }} />
      <img src="/perf-assets/photo.bmp" alt="Sample photo, loaded lazily" width={400} height={300} loading="lazy" style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
