export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ updatedAt: new Date().toISOString() });
}
