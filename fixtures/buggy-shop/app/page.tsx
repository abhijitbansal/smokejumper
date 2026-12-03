import { products, formatPrice } from '@/lib/products';
import { ProductsPrefetch } from './products-prefetch';

export default function Home() {
  return (
    <>
      <link rel="prefetch" href="/api/products" />
      <h1>Buggy Shop</h1>
      <p>Gear for long days outside.</p>
      <section role="region" aria-roledescription="carousel" aria-label="Featured gear">
        <h2>Featured</h2>
        <div className="carousel-track">
          <div className="carousel-slides">
            {products.slice(0, 4).map((p) => (
              <div key={p.id} className="carousel-slide">
                <p>{p.name}</p>
                <p>{formatPrice(p.priceCents)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <ProductsPrefetch />
    </>
  );
}
