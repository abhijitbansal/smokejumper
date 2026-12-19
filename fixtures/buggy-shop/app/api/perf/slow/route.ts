export const dynamic = 'force-dynamic';

const MAX_MS = 10_000;

// Answers after `ms` milliseconds (clamped to 10 s): 2,500 is the planted slow call, 0 is the trap.
export async function GET(request: Request) {
  const asked = Number(new URL(request.url).searchParams.get('ms'));
  const ms = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), MAX_MS) : 0;
  await new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
  return Response.json({ waitedMs: ms });
}
