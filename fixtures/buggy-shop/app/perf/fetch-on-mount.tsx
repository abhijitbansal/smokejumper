'use client';

import { useEffect, useState } from 'react';

/** Fetches each URL once on mount and reads the whole body, so the request finishes inside the page pass. */
export function FetchOnMount({ urls }: { urls: string[] }) {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let cancelled = false;
    for (const url of urls) {
      fetch(url)
        .then((response) => response.arrayBuffer())
        .then(() => {
          if (!cancelled) setLoaded((n) => n + 1);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [urls]);
  return (
    <p>
      Loaded {loaded} of {urls.length} requests.
    </p>
  );
}
