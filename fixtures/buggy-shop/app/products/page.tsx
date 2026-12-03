import { products, formatPrice } from '@/lib/products';

export default function Products() {
  return (
    <>
      <h1>Products</h1>
      <ul className="grid">
        {products.map((p) => (
          <li key={p.id} className="card">
            <h2>
              <a href={`/products/${p.id}`}>{p.name}</a>
            </h2>
            <p>{formatPrice(p.priceCents)}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
