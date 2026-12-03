import { products, formatPrice } from '@/lib/products';

export default function Compare() {
  return (
    <>
      <h1>Compare</h1>
      <table>
        <caption>Price comparison</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Price</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <th scope="row">{p.name}</th>
              <td>{formatPrice(p.priceCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
