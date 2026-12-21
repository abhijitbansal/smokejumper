// Planted bug: the load waits 7 s for a 1x1 image (over the 5 s warn limit, under the 10 s fail limit): `slow-load` and
// `slow-request`, both at the `warn` band.
export default function SlowLoadWarn() {
  return (
    <>
      <h1>Slow page load, warning only</h1>
      <p>This page waits 7 seconds for one tiny image before it has loaded.</p>
      <img src="/api/perf/slow-asset?ms=7000" alt="" width={1} height={1} />
    </>
  );
}
