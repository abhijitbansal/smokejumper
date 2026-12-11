import { formatPrice } from '@/lib/format';
import { cartTotal } from '@/lib/legacy';

export default function CartPage() {
  return <p>Total: {formatPrice(cartTotal([5, 10]))}</p>;
}
