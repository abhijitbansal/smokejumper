import styles from './ProductCard.module.css';

export default function ProductCard({ name, price }: { name: string; price: string }) {
  return (
    <article className={styles.card}>
      <h2>{name}</h2>
      <p>{price}</p>
    </article>
  );
}
