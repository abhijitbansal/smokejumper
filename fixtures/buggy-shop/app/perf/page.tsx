import Link from 'next/link';

const pages = [
  { slug: 'oversized-image', label: 'Oversized image' },
  { slug: 'uncompressed-text', label: 'Uncompressed text' },
  { slug: 'no-cache-static', label: 'Static file with no cache' },
  { slug: 'large-js', label: 'Large script' },
  { slug: 'heavy-page', label: 'Heavy page' },
  { slug: 'slow-api', label: 'Slow API call' },
  { slug: 'render-blocking', label: 'Render-blocking stylesheet' },
  { slug: 'lazy-offscreen', label: 'Image far below the fold' },
  { slug: 'unused-js', label: 'Unused script' },
  { slug: 'slow-load', label: 'Page load over 10 s' },
  { slug: 'slow-load-warn', label: 'Page load over 5 s' },
  { slug: 'slow-request', label: 'Slow request after load' },
  { slug: 'slow-ok', label: 'Slow load under the limit' },
  { slug: 'ok', label: 'Near misses that are fine' },
];

export default function PerfLab() {
  return (
    <>
      <h1>Perf lab</h1>
      <p>One page per planted performance bug, and one page of near misses.</p>
      <ul>
        {pages.map((p) => (
          <li key={p.slug}>
            {/* No prefetch: Next would load the linked pages' images and stylesheets here, and this index must stay free of perf findings. */}
            <Link href={`/perf/${p.slug}`} prefetch={false}>
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
