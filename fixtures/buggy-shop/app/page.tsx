import { products, formatPrice } from '@/lib/products';

export default function Home() {
  return (
    <>
      <h1>Buggy Shop</h1>
      <p>Gear for long days outside.</p>
      <h2>Featured</h2>
      <ul className="grid">
        {products.slice(0, 3).map((p) => (
          <li key={p.id} className="card">
            <a href={`/products/${p.id}`}>{p.name}</a>
            <p>{formatPrice(p.priceCents)}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
