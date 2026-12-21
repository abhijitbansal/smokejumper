// Near miss, no bug (traps `trap-perf-slow-load-under` and `trap-perf-slow-request-under`): the load waits 3 s for a 1x1
// image, under the 5 s warn limit of `slow-load` and `slow-request`.
export default function SlowOk() {
  return (
    <>
      <h1>Slow enough to notice, not enough to flag</h1>
      <p>This page waits 3 seconds for one tiny image before it has loaded.</p>
      <img src="/api/perf/slow-asset?ms=3000" alt="" width={1} height={1} />
    </>
  );
}
