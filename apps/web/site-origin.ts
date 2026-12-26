// The company's public site (repo trova-website, its own Vercel project) is shown inside this
// app's address, so people have one link and one sign-in for both. SITE_ORIGIN, read at build
// time: its address, or empty to show the built-in home page (app/welcome) instead. Not
// trova-org.vercel.app: that one sends people here.
const DEFAULT_ORIGIN = 'https://trova-website-taupe.vercel.app';

export function siteOrigin(): string {
  return (process.env.SITE_ORIGIN ?? DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
}

/** What the site owns besides `/`. No screen of the app may use these paths. */
export const SITE_PATHS: readonly string[] = [
  '/:page(erp|hospital|training|water|iptv|terms|privacy)',
  '/:dir(css|js|vendor|fonts|brand)/:path*',
  // By folder: /assets itself is the fixed assets screen.
  '/assets/:dir(app|bg|hero|people|stage|video)/:path*',
  '/assets/grain.svg',
  '/favicon.svg',
];

export function siteRewrites(origin = siteOrigin()) {
  if (!origin) return [];
  return [
    ...SITE_PATHS.map((source) => ({
      source,
      destination: `${origin}${source.replace(/\([^)]*\)/g, '')}`,
    })),
    // The site's sign-up page follows its choice of activity; /register alone is the app's own.
    {
      source: '/register',
      has: [{ type: 'query' as const, key: 'activity' }],
      destination: `${origin}/register`,
    },
  ];
}
