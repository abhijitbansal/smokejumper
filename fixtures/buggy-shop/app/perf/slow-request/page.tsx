import { FetchOnMount } from '../fetch-on-mount';

// Planted bug: one `fetch` after load answers after 7 s (over the 5 s warn limit): `slow-request` at the `warn` band.
// Trap `trap-perf-slow-api-not-doubled`: `slow-api` is not raised for a request that `slow-request` reports. The page
// itself loads at once, so there is no `slow-load`.
export default function SlowRequest() {
  return (
    <>
      <h1>Slow request after load</h1>
      <FetchOnMount urls={['/api/perf/slow?ms=7000']} />
    </>
  );
}
