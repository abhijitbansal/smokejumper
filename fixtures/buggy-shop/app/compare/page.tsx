import { products, formatPrice } from '@/lib/products';

export default function Compare() {
  return (
    <>
      <h1>Compare</h1>
      <table style={{ width: 900 }}>
        <caption>Price comparison</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Price</th>
            <th scope="col">Notes</th>
          </tr>
        </thead>
        <tbody>
          {products.slice(0, 4).map((p) => (
            <tr key={p.id}>
              <th scope="row">{p.name}</th>
              <td>{formatPrice(p.priceCents)}</td>
              <td>{p.blurb}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
