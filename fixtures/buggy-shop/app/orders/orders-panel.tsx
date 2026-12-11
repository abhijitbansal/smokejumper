'use client';

import { useEffect, useState } from 'react';

export function OrdersPanel() {
  const [message, setMessage] = useState('Checking your orders...');
  useEffect(() => {
    fetch('/api/orders')
      .then((res) => setMessage(res.status === 401 ? 'Log in to see your past orders.' : 'You have past orders.'))
      .catch(() => setMessage('Orders are unavailable.'));
  }, []);
  return <p>{message}</p>;
}
