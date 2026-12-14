// Planted bug: a script that transfers about 450 KB (over the 300 KB default). It runs in full, so it is not unused.
export default function LargeJs() {
  return (
    <>
      <h1>Large script</h1>
      <script async src="/perf-assets/big.js" />
    </>
  );
}
