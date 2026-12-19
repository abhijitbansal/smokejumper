// Planted bug: a static image served with `Cache-Control: no-store`.
export default function NoCacheStatic() {
  return (
    <>
      <h1>Static file with no cache</h1>
      <img src="/perf-assets/badge.bmp" alt="Sample badge" width={40} height={30} style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
