import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'قائمة الطعام',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function TableMenuLayout({ children }: { children: ReactNode }) {
  return children;
}
