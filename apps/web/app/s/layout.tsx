import type { Viewport } from 'next';
import type { ReactNode } from 'react';
import './site.css';

export const maxDuration = 60;

// The visitor's site is light only, whatever the Trova theme of this browser.
export const viewport: Viewport = { themeColor: '#ffffff', colorScheme: 'light' };

export default function SitesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Alexandria:wght@500;700;800&family=Almarai:wght@400;700;800&family=Inter:wght@400;500;600;700&display=swap"
      />
      <div className="st-root">{children}</div>
    </>
  );
}
