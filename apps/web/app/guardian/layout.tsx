import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'صفحة ولي الأمر',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function GuardianLayout({ children }: { children: ReactNode }) {
  return children;
}
