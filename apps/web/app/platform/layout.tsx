import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PanelBar } from '../../components/platform/panel-bar';

export const metadata: Metadata = {
  title: 'لوحة المالك',
  robots: { index: false, follow: false },
};

/** Trova staff only. Access is decided by the server on every call, never here. */
export default function PlatformLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PanelBar />
      {children}
    </>
  );
}
