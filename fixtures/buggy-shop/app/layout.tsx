import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Buggy Shop',
  description: 'Fixture app for the smokejumper test suite.',
};

const links = [
  { href: '/', label: 'Home' },
  { href: '/products', label: 'Products' },
  { href: '/compare', label: 'Compare' },
  { href: '/cart', label: 'Cart' },
  { href: '/checkout', label: 'Checkout' },
  { href: '/deals', label: 'Deals' },
  { href: '/orders', label: 'Orders' },
  { href: '/about', label: 'About' },
  { href: '/blog', label: 'Blog' },
  { href: '/login', label: 'Log in' },
  { href: '/account', label: 'Account' },
];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <nav aria-label="Main">
            <ul>
              {links.map((l) => (
                <li key={l.href}>
                  <a href={l.href}>{l.label}</a>
                </li>
              ))}
            </ul>
          </nav>
        </header>
        <main>{children}</main>
        <footer>
          <p>Buggy Shop is a fixture for testing smokejumper.</p>
        </footer>
      </body>
    </html>
  );
}
