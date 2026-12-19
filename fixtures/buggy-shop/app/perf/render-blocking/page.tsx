// Planted bug: a 40 KB (gzipped) stylesheet in the head. React 19 hoists a `<link rel="stylesheet" precedence>` into the head, where it blocks rendering.
export default function RenderBlocking() {
  return (
    <>
      <link rel="stylesheet" href="/perf-assets/blocking.css" precedence="default" />
      <h1>Render-blocking stylesheet</h1>
    </>
  );
}
