import { notFound } from 'next/navigation';
import { products, formatPrice } from '@/lib/products';

export function generateStaticParams() {
  return products.map((p) => ({ id: p.id }));
}

const SPEC_SHEET = 'sku=TRAIL-PACK-30L; volume_litres=30; weight_grams=980; fabric=recycled-ripstop-nylon-210d; warranty_years=10; care=hand-wash-cold-air-dry-only';

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = products.find((p) => p.id === id);
  if (!product) notFound();
  return (
    <>
      <h1 className="wrap-anywhere">{product.name}</h1>
      <img className="product-image" src="/images/missing-product.png" alt={product.alt} width={320} height={200} loading="lazy" />
      <p>{product.blurb}</p>
      <p>{formatPrice(product.priceCents)}</p>
      <h2>Specification</h2>
      <pre tabIndex={0} aria-label="Specification sheet">{SPEC_SHEET}</pre>
    </>
  );
}
