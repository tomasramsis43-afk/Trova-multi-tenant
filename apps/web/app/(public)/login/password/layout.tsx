import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'تغيير كلمة المرور' };

export default function PasswordLayout({ children }: { children: ReactNode }) {
  return children;
}
