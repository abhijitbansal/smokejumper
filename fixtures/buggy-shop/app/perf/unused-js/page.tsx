// Planted bug: a 700 KB script of functions that nothing calls (it gzips far below the 300 KB `large-js` limit).
export default function UnusedJs() {
  return (
    <>
      <h1>Unused script</h1>
      <script async src="/perf-assets/unused.js" />
    </>
  );
}
