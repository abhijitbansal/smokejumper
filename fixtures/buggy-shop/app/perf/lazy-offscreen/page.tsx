// Planted bug: a 360 KB image 4,000 px down the page with no `loading="lazy"`, so it downloads although nobody sees it yet.
export default function LazyOffscreen() {
  return (
    <>
      <h1>Image far below the fold</h1>
      <div aria-hidden="true" style={{ height: 4000 }} />
      <img src="/perf-assets/photo.bmp" alt="Sample photo" width={400} height={300} style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
