import { noise } from '@/lib/perf-payload';

export const dynamic = 'force-dynamic';

const BLOB_BYTES = 900 * 1024;

// 900 KB of octet-stream noise per call. The number is a path segment, not a query: four calls of one path
// would be a `duplicate-requests` finding, four calls of four paths are four requests.
export async function GET(_request: Request, { params }: { params: Promise<{ n: string }> }) {
  const { n } = await params;
  return new Response(noise(BLOB_BYTES, Number(n) || 0), { headers: { 'content-type': 'application/octet-stream' } });
}
