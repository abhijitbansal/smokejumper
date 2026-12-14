import { FetchOnMount } from '../fetch-on-mount';

// Planted bug: the page loads 20 KB of JSON that is sent with no compression.
export default function UncompressedText() {
  return (
    <>
      <h1>Uncompressed text</h1>
      <FetchOnMount urls={['/api/perf/text?raw=1']} />
    </>
  );
}
