'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ThemeToggle } from '../../app/theme-toggle';
import { Logo } from '../logo';

const PAGES = [
  ['/platform', 'الشركات'],
  ['/platform/users', 'المستخدمون'],
  ['/platform/plans', 'الباقات'],
  ['/platform/log', 'سجل العمليات'],
  ['/platform/support', 'الدعم الفني'],
  ['/platform/announcements', 'الإعلانات'],
  ['/platform/health', 'صحة النظام'],
] as const;

export function PanelBar() {
  const path = usePathname();
  const current = path.startsWith('/platform/companies') ? '/platform' : path;
  return (
    <header className="t-top">
      <Link className="t-brand" href="/platform">
        <Logo />
        <span>لوحة المالك</span>
      </Link>
      <nav className="t-row" aria-label="أقسام لوحة المالك">
        {PAGES.map(([href, label]) => (
          <Link
            key={href}
            href={href}
            className={`t-btn t-btn-sm ${href === current ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-current={href === current ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      <div className="t-row t-push">
        <Link href="/" className="t-btn t-btn-ghost t-btn-sm">
          العودة للبرنامج
        </Link>
        <ThemeToggle />
      </div>
    </header>
  );
}
