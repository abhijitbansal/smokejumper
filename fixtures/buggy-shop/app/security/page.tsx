import Link from 'next/link';

const pages = [
  { slug: 'missing-headers', label: 'Page with no security headers' },
  { slug: 'server-disclosure', label: 'Header that names the framework' },
  { slug: 'cookie-flags', label: 'Session cookie with no flags' },
  { slug: 'open-cors', label: 'Open CORS with credentials' },
  { slug: 'secret-in-page', label: 'Key printed in the page' },
  { slug: 'secret-in-url', label: 'Credential sent to another origin' },
  { slug: 'ok', label: 'Near misses that are fine' },
];

export default function SecurityLab() {
  return (
    <>
      <h1>Security lab</h1>
      <p>One page per planted security bug, and one page of near misses.</p>
      <ul>
        {pages.map((p) => (
          <li key={p.slug}>
            {/* No prefetch: this index must request nothing of the pages it links, as `/perf` does not. */}
            <Link href={`/security/${p.slug}`} prefetch={false}>
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
