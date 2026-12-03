import { cartItems, products, formatPrice, FLAT_SHIPPING_CENTS } from '@/lib/products';

export default function Checkout() {
  const itemsTotal = cartItems.reduce((sum, item) => {
    const product = products.find((p) => p.id === item.productId);
    return sum + (product ? product.priceCents * item.quantity : 0);
  }, 0);
  return (
    <>
      <h1>Checkout</h1>
      <h2>Order summary</h2>
      <ul>
        {cartItems.map((item) => {
          const product = products.find((p) => p.id === item.productId);
          return product ? (
            <li key={item.productId}>
              {product.name} x {item.quantity}: {formatPrice(product.priceCents * item.quantity)}
            </li>
          ) : null;
        })}
      </ul>
      <p>Items: {formatPrice(itemsTotal)}</p>
      <p>Shipping: {formatPrice(FLAT_SHIPPING_CENTS)}</p>
      {/* Planted bug: the total ignores shipping. */}
      <p>Total: {formatPrice(itemsTotal)}</p>
      <h2>Shipping details</h2>
      <form method="get" action="/checkout/confirmation">
        <label htmlFor="name">Full name</label>
        <input id="name" name="name" autoComplete="name" required />
        {/* Planted bug: no label, aria-label, title or placeholder. */}
        <input id="email" name="email" type="email" autoComplete="email" />
        <label htmlFor="address">Shipping address</label>
        <input id="address" name="address" autoComplete="street-address" required />
        <label htmlFor="shipping">Shipping method</label>
        <select id="shipping" name="shipping" defaultValue="standard">
          <option value="standard">Standard shipping</option>
          <option value="express">Express shipping</option>
        </select>
        <button type="submit">Place order</button>
      </form>
    </>
  );
}
