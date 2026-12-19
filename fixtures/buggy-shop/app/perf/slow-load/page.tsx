// Planted bug: the page's load event waits 12 s for a 1x1 image (over the 10 s fail limit): `slow-load` and, for the image
// itself, `slow-request`, both at the `fail` band. The delay is in the image, so the document answers the link probe at once.
export default function SlowLoad() {
  return (
    <>
      <h1>Slow page load</h1>
      <p>This page waits 12 seconds for one tiny image before it has loaded.</p>
      <img src="/api/perf/slow-asset?ms=12000" alt="" width={1} height={1} />
    </>
  );
}
