'use client';

import { useEffect, useState } from 'react';

export function ProductsPrefetch() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    fetch('/api/products')
      .then((r) => r.json())
      .then((items: unknown[]) => setCount(items.length));
  }, []);
  return <p>{count === null ? 'Loading catalogue size...' : `${count} products in the catalogue.`}</p>;
}
