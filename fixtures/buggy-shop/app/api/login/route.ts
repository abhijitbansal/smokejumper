import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, SESSION_VALUE } from '@/lib/products';

export function POST(request: NextRequest) {
  const response = NextResponse.redirect(new URL('/account', request.url), 303);
  response.cookies.set(SESSION_COOKIE, SESSION_VALUE, { path: '/', httpOnly: true, sameSite: 'lax' });
  return response;
}
