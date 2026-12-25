import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// The template is repeated so the pages under /login keep the "| Trova" ending.
export const metadata: Metadata = {
  title: { default: 'تسجيل الدخول', template: '%s | Trova' },
};

export default function LoginLayout({ children }: { children: ReactNode }) {
  return children;
}
