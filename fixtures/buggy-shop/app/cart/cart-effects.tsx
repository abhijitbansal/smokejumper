'use client';

import { useEffect, useState } from 'react';

export function CartEffects() {
  const [synced, setSynced] = useState(false);
  // Planted bug: no dependency array, so the effect runs again after the state update.
  useEffect(() => {
    fetch('/api/cart').catch(() => undefined);
    setSynced(true);
  });
  useEffect(() => {
    const poll = () => fetch('/api/cart/poll').catch(() => undefined);
    poll();
    const timer = setInterval(poll, 5000);
    return () => clearInterval(timer);
  }, []);
  return <p>{synced ? 'Cart synced.' : 'Syncing cart...'}</p>;
}
