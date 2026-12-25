import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'دعوة للانضمام' };

export default function AcceptInvitationLayout({ children }: { children: ReactNode }) {
  return children;
}
