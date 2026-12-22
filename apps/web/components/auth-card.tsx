import type { ReactNode } from 'react';
import { Logo } from './logo';

export function AuthCard({
  title,
  subtitle,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  wide?: boolean | 'xl';
}) {
  return (
    <section
      className="t-auth-card"
      style={wide ? { width: `min(${wide === 'xl' ? 960 : 560}px, 100%)` } : undefined}
    >
      <div className="t-auth-head">
        <Logo />
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {children}
    </section>
  );
}
