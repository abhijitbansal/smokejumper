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

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: '/((?!api/|_next/|security/missing-headers).*)', headers: DOCUMENT_HEADERS }];
  },
};

export default config;
