import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { englishUi } from '../lib/i18n';
import { LocaleRoot } from '../lib/i18n/locale-root';
import { languageScript } from '../lib/i18n/pre-paint';
import './globals.css';
import './styles/fonts.css';

const DESCRIPTION = 'Trova — نظام ERP سحابي للشركات في السعودية ومصر';
// Vercel sets these; link previews need absolute addresses.
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;

export const metadata: Metadata = {
  metadataBase: new URL(host ? `https://${host}` : 'http://localhost:3000'),
  title: { default: 'Trova', template: '%s | Trova' },
  description: DESCRIPTION,
  // Titles and texts of the preview come from each page's own; the image is opengraph-image.png.
  openGraph: { siteName: 'Trova', locale: 'ar_SA', type: 'website' },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#eceef6' },
    { media: '(prefers-color-scheme: dark)', color: '#131129' },
  ],
};

// Theme and table density are read before paint so the page never flashes.
const themeScript = `try{var d=document.documentElement,t=localStorage.getItem('trova-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches)){d.dataset.theme='dark'}if(localStorage.getItem('trova-density')==='compact'){d.dataset.density='compact'}}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className="t-app" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {englishUi() ? <script dangerouslySetInnerHTML={{ __html: languageScript }} /> : null}
      </head>
      <body>
        <LocaleRoot>{children}</LocaleRoot>
      </body>
    </html>
  );
}
