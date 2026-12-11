import Link from 'next/link';
import { products, formatPrice } from '@/lib/products';

export default function Products() {
  return (
    <>
      <h1>Products</h1>
      <ul className="grid product-list">
        {products.map((p) => (
          <li key={p.id} className="card product-card">
            <h2>
              <Link href={`/products/${p.id}`}>{p.name}</Link>
            </h2>
            <p>{formatPrice(p.priceCents)}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
