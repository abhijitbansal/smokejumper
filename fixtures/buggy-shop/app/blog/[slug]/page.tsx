import { notFound } from 'next/navigation';

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ slug: 'hello' }];
}

export default async function Post({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug !== 'hello') notFound();
  return (
    <article>
      <h1>Hello from Buggy Shop</h1>
      <p>This is the first post.</p>
    </article>
  );
}
