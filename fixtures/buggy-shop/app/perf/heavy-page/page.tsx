import { FetchOnMount } from '../fetch-on-mount';

// Planted bugs: four 900 KB downloads (3.5 MB, over the 3 MB default) and, in this route's spec, a 1,000 KB transfer budget.
// Four paths, not four calls of one path: that would be a `duplicate-requests` finding.
export default function HeavyPage() {
  return (
    <>
      <h1>Heavy page</h1>
      <FetchOnMount urls={['/api/perf/blob/1', '/api/perf/blob/2', '/api/perf/blob/3', '/api/perf/blob/4']} />
    </>
  );
}
