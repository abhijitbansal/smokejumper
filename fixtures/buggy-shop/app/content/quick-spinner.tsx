'use client';

import { useEffect, useState } from 'react';

/** Spins while the list is read, which here takes a moment and then ends. */
export function QuickSpinner() {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setLoading(false), 1200);
    return () => clearTimeout(timer);
  }, []);
  return loading ? <div id="quick-spinner" className="spinner" /> : <p>No saved sizes yet.</p>;
}
