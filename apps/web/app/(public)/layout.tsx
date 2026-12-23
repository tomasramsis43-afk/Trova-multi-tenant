import type { ReactNode } from 'react';
import { LanguageSwitch } from '../../components/shell/language-switch';
import { ThemeToggle } from '../theme-toggle';

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main className="t-auth">
      <div className="t-auth-tools">
        <LanguageSwitch />
        <ThemeToggle />
      </div>
      {children}
    </main>
  );
}
