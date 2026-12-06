// Planted case: the response never completes within the default `navigationMs` (30 s).
// Dynamic so the build does not prerender (and wait on) it; the delay is a timer on the
// event loop, so the server keeps answering every other route while this request hangs.
export const dynamic = 'force-dynamic';

const NEVER_MS = 5 * 60_000;

export default async function Slow() {
  await new Promise<void>((resolve) => setTimeout(resolve, NEVER_MS).unref());
  return <h1>Finally loaded</h1>;
}
