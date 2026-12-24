import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { earlySessionScript } from '../../lib/early-session';

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {/* A constant of ours with nothing from anyone in it, like the theme script of the root layout. */}
      {/* eslint-disable-next-line no-restricted-syntax */}
      <script dangerouslySetInnerHTML={{ __html: earlySessionScript }} />
      <AppShell>{children}</AppShell>
    </>
  );
}
