import ProductCard from '@/components/ProductCard';
import { products } from '@/lib/catalog';
import { formatPrice } from '@/lib/format';

export default function ProductsPage() {
  return (
    <ul>
      {products.map((p) => (
        <li key={p.id}>
          <ProductCard name={p.name} price={formatPrice(p.price)} />
        </li>
      ))}
    </ul>
  );
}
