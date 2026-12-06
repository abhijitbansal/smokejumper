import { useEffect, useState } from 'react';

const FIRST_DELAY_MS = 500;
const MAX_POLLS = 5;

export function Status() {
  const [state, setState] = useState('waiting for the first check');
  useEffect(() => {
    let polls = 0;
    let timer;
    let stopped = false;
    // Exponential backoff: ask at once, then again after 0.5 s, 1 s, 2 s, and give up after the fifth answer.
    const poll = async () => {
      const res = await fetch('/api/status');
      const body = await res.json();
      polls += 1;
      if (stopped) return;
      setState(body.ready ? 'ready' : `not ready after ${polls} checks`);
      if (!body.ready && polls < MAX_POLLS) timer = setTimeout(poll, FIRST_DELAY_MS * 2 ** (polls - 1));
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return (
    <>
      <h1>Status</h1>
      <p>
        Sync service: <strong>{state}</strong>
      </p>
    </>
  );
}
