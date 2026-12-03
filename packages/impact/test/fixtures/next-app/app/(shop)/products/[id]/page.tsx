import ProductCard from '../../../../components/ProductCard';
import { products } from '@/lib/catalog';
import { formatPrice } from '@/lib/format';

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = products.find((p) => p.id === id) ?? products[0]!;
  return <ProductCard name={product.name} price={formatPrice(product.price)} />;
}
