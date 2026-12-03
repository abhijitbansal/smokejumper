export default function Checkout() {
  return (
    <>
      <h1>Checkout</h1>
      <form method="get" action="/checkout/confirmation">
        <label htmlFor="name">Full name</label>
        <input id="name" name="name" autoComplete="name" required />
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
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
