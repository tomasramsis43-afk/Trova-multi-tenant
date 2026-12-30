import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'صفحة المستأجر',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function TenantLayout({ children }: { children: ReactNode }) {
  return children;
}
