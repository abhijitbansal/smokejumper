import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Basics lab' };

/**
 * The basics lab of the `page-basics` check. This page is its look-alike: a title of its own, and no link preview, which a
 * site on this machine does not need.
 */
export default function Basics() {
  return (
    <>
      <h1>Basics lab</h1>
      <p>
        <Link href="/basics/untitled">A page with no title</Link>
      </p>
      <p>
        <a href="/basics/no-lang">A page with no language</a>
      </p>
    </>
  );
}
