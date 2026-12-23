import type { ReactNode } from 'react';
import { ThemeToggle } from '../theme-toggle';

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main className="t-auth">
      <div className="t-auth-tools">
        <ThemeToggle />
      </div>
      {children}
    </main>
  );
}
