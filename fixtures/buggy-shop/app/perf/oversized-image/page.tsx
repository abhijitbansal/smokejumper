// Planted bug: a 400x300 file (360 KB) shown at 80x60, 25 times the pixels (6.25 times even at a device pixel ratio of 2).
export default function OversizedImage() {
  return (
    <>
      <h1>Oversized image</h1>
      <img src="/perf-assets/photo.bmp" alt="Sample photo" width={80} height={60} style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
