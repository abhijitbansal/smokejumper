import { FetchOnMount } from '../fetch-on-mount';

// Planted bug: an API call that takes 2.5 s (over the 1 s default).
export default function SlowApi() {
  return (
    <>
      <h1>Slow API call</h1>
      <FetchOnMount urls={['/api/perf/slow?ms=2500']} />
    </>
  );
}
