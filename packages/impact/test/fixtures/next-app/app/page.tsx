import Link from 'next/link';
import { formatPrice } from '@/lib';

export default function Home() {
  return (
    <section>
      <h1>Fixture Shop</h1>
      <p>Everything from {formatPrice(5)}</p>
      <Link href="/products">Browse products</Link>
    </section>
  );
}
