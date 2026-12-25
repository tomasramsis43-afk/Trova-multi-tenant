import { NextResponse, type NextRequest } from 'next/server';

// /v1/* is rewritten to the API (next.config.ts), which would otherwise see this server's
// address for every visitor. Report the real one, signed with a secret both sides hold.
// `/` without a session cookie is the public home page; the address stays `/`. Only the
// cookie's presence is looked at: the app and the API still decide who is signed in.
export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname === '/') {
    if (request.cookies.has('trova_session')) return NextResponse.next();
    const home = request.nextUrl.clone();
    home.pathname = '/welcome';
    return NextResponse.rewrite(home);
  }
  const headers = new Headers(request.headers);
  headers.delete('x-trova-client-ip');
  headers.delete('x-trova-proxy-secret');
  const secret = process.env.PROXY_SHARED_SECRET;
  // Set by the hosting platform; a visitor cannot override it there.
  const ip = request.headers.get('x-real-ip');
  if (secret && ip) {
    headers.set('x-trova-client-ip', ip);
    headers.set('x-trova-proxy-secret', secret);
  }
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/', '/v1/:path*'] };
