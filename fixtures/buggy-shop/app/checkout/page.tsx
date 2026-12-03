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
        <label htmlFor="street">Street address</label>
        <input id="street" name="street" autoComplete="street-address" required />
        <fieldset>
          <legend>Shipping method</legend>
          <label>
            <input type="radio" name="shipping" value="standard" /> Standard shipping
          </label>
          <label>
            <input type="radio" name="shipping" value="express" /> Express shipping
          </label>
        </fieldset>
        <button type="submit">Place order</button>
      </form>
    </>
  );
}
