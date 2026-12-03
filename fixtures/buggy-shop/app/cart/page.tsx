import { CartEffects } from './cart-effects';
import { cartItems, products, formatPrice } from '@/lib/products';

export default function Cart() {
  const lines = cartItems.flatMap((item) => {
    const product = products.find((p) => p.id === item.productId);
    return product ? [{ product, quantity: item.quantity }] : [];
  });
  const total = lines.reduce((sum, l) => sum + l.product.priceCents * l.quantity, 0);
  return (
    <>
      <h1>Your cart</h1>
      <ul>
        {lines.map((l) => (
          <li key={l.product.id}>
            {l.product.name} x {l.quantity}: {formatPrice(l.product.priceCents * l.quantity)}
          </li>
        ))}
      </ul>
      <CartEffects />
      <p>Subtotal: {formatPrice(total)}</p>
      <p>
        <a href="/checkout">Continue to checkout</a>
      </p>
    </>
  );
}
