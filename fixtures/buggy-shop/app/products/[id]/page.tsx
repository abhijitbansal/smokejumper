import { notFound } from 'next/navigation';
import { products, formatPrice } from '@/lib/products';

export function generateStaticParams() {
  return products.map((p) => ({ id: p.id }));
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = products.find((p) => p.id === id);
  if (!product) notFound();
  return (
    <>
      <h1>{product.name}</h1>
      <img className="product-image" src={product.image} alt={product.alt} width={320} height={200} />
      <p>{product.blurb}</p>
      <p>{formatPrice(product.priceCents)}</p>
    </>
  );
}
