import Link from 'next/link';

export default function Blog() {
  return (
    <>
      <h1>Blog</h1>
      <ul>
        <li>
          <Link href="/blog/hello">Hello from Buggy Shop</Link>
        </li>
        <li>
          <Link href="/blog/missing-post">Packing for a long weekend</Link>
        </li>
      </ul>
    </>
  );
}
