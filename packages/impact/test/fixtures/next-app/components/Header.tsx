import Link from 'next/link';
import styles from '@/components/Header.module.css';

export default function Header() {
  return (
    <header className={styles.header}>
      <nav aria-label="Main">
        <Link href="/">Home</Link> <Link href="/products">Products</Link> <Link href="/cart">Cart</Link>
      </nav>
    </header>
  );
}
