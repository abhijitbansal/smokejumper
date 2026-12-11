export interface Product {
  id: string;
  name: string;
  priceCents: number;
  blurb: string;
  image: string;
  alt: string;
}

export const products: Product[] = [
  { id: '1', name: 'Trail Pack 30L', priceCents: 8900, blurb: 'A light daypack with a rain cover.', image: '/images/pack.svg', alt: 'Green backpack with a rain cover' },
  { id: '2', name: 'Summit Bottle', priceCents: 2400, blurb: 'Insulated steel, keeps drinks cold for a day.', image: '/images/bottle.svg', alt: 'Blue steel water bottle' },
  { id: '3', name: 'Ridge Headlamp', priceCents: 3900, blurb: 'Three brightness modes and a red light.', image: '/images/lamp.svg', alt: 'Black headlamp with an elastic strap' },
  { id: '4', name: 'Camp Stove', priceCents: 5900, blurb: 'Folds flat and boils a litre in four minutes.', image: '/images/stove.svg', alt: 'Small folding camp stove' },
  { id: '5', name: 'Supercalifragilisticexpialidocious-Trailpack-Extended', priceCents: 12900, blurb: 'Our biggest pack, with a name to match.', image: '/images/pack.svg', alt: 'Large green backpack' },
];

export const FLAT_SHIPPING_CENTS = 500;

export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export const cartItems = [
  { productId: '1', quantity: 1 },
  { productId: '2', quantity: 2 },
];

export const SESSION_COOKIE = 'session';
export const SESSION_VALUE = 'test-user';
