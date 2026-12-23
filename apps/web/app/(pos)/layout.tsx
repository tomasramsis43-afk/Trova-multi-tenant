import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './pos.css';
import { RegisterServiceWorker } from './register-sw';

export const metadata: Metadata = { manifest: '/manifest.webmanifest' };

export default function PosLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <RegisterServiceWorker />
      {children}
    </>
  );
}
