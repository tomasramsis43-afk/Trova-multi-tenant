import type { NextConfig } from 'next';
import { siteOrigin, siteRewrites } from './site-origin';

// The browser talks to one origin. /v1/* is forwarded to the API so its cookies are
// first-party (SameSite=Lax works, the CSRF cookie is readable). Set API_ORIGIN at
// build time, for example https://api.trova.example, with no trailing slash.
const apiOrigin = (process.env.API_ORIGIN ?? 'http://localhost:4000').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Fixed at build, like the rewrites below, so proxy.ts always agrees with them.
  env: { SITE_ORIGIN: siteOrigin() },
  async rewrites() {
    return {
      beforeFiles: siteRewrites(),
      afterFiles: [{ source: '/v1/:path*', destination: `${apiOrigin}/v1/:path*` }],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          // Only the directives that need no nonce: framing, <base>, plugins and form targets.
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
