import type { NextRequest } from 'next/server';
import { SESSION_COOKIE, SESSION_VALUE } from '@/lib/products';

export function GET(request: NextRequest) {
  if (request.cookies.get(SESSION_COOKIE)?.value !== SESSION_VALUE) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  return Response.json({ orders: [{ id: 'SJ-1000', totalCents: 11700 }] });
}
