import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './rep.css';
import { RegisterServiceWorker } from '../(pos)/register-sw';

export const metadata: Metadata = { manifest: '/rep.webmanifest' };

export default function RepLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <RegisterServiceWorker />
      {children}
    </>
  );
}
