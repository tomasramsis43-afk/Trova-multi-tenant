import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'تأكيد البريد الإلكتروني' };

export default function VerifyEmailLayout({ children }: { children: ReactNode }) {
  return children;
}
