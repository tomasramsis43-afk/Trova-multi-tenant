import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './display.css';

export const metadata: Metadata = {
  title: 'شاشة النداء',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function DisplayLayout({ children }: { children: ReactNode }) {
  return children;
}
