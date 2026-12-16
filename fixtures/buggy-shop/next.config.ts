import type { NextConfig } from 'next';

/**
 * What a real site sends with a page. `frame-ancestors` restricts nothing a page loads. Every page route gets them, so
 * an unplanted `security` finding is a false positive (D288); `/security/missing-headers` is the planted page without
 * them.
 */
const DOCUMENT_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

/** The planted headers of the security lab, and on `/security/ok` their near misses. */
const SECURITY_LAB = [
  { source: '/security/server-disclosure', headers: [{ key: 'X-Powered-By', value: 'buggy-shop' }] },
  { source: '/security/cookie-flags', headers: [{ key: 'Set-Cookie', value: 'sid=fixture; Path=/security/cookie-flags' }] },
  {
    source: '/security/open-cors',
    headers: [
      { key: 'Access-Control-Allow-Origin', value: '*' },
      { key: 'Access-Control-Allow-Credentials', value: 'true' },
    ],
  },
  {
    source: '/security/ok',
    headers: [
      { key: 'Server', value: 'buggy-shop' },
      { key: 'Access-Control-Allow-Origin', value: '*' },
      { key: 'Set-Cookie', value: 'theme=dark; Path=/security/ok' },
    ],
  },
];

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: '/((?!api/|_next/|security/missing-headers).*)', headers: DOCUMENT_HEADERS }, ...SECURITY_LAB];
  },
};

export default config;
