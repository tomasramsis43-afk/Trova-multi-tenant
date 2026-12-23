'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { DensityToggle, ThemeToggle } from '../../app/theme-toggle';
import { messageFor } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';
import { Logo } from '../logo';

/** Closes a popover on Escape or a click outside it. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, close]);
  return ref;
}

function initials(email: string): string {
  const name = email.split('@')[0] ?? '';
  return name.slice(0, 2).toUpperCase();
}

export function TopBar({ title, unread }: { title: string; unread: number }) {
  const { me, access, switchCompany, signOut } = useSession();
  const path = usePathname();
  const [companyOpen, setCompanyOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const companyRef = useDismiss(companyOpen, () => setCompanyOpen(false));
  const userRef = useDismiss(userOpen, () => setUserOpen(false));
  const name = access.company.tradeName ?? access.company.legalName;

  async function pick(id: string) {
    setCompanyOpen(false);
    if (id === access.companyId) return;
    try {
      await switchCompany(id);
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <header className="t-top">
      <Link className="t-brand" href="/" aria-label="Trova: الرئيسية">
        <Logo />
        <span>Trova</span>
      </Link>
      <nav className="t-crumbs" aria-label="المسار">
        <b>{title}</b>
      </nav>
      {error ? (
        <span className="t-error" role="alert">
          {error}
        </span>
      ) : null}
      <div className="t-row t-push">
        <div className="t-menu-anchor" ref={companyRef} data-tour="company">
          <button
            className="t-ctx"
            type="button"
            aria-haspopup="menu"
            aria-expanded={companyOpen}
            aria-label={`الشركة الحالية: ${name}. تبديل الشركة`}
            onClick={() => setCompanyOpen((v) => !v)}
          >
            {name}
            <Icon name="chevron" size={14} />
          </button>
          {companyOpen ? (
            <div className="t-menu" role="menu">
              <span className="t-menu-label">شركاتك</span>
              {me.companies.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  className="t-menu-item"
                  aria-current={c.id === access.companyId ? 'true' : undefined}
                  onClick={() => pick(c.id)}
                >
                  <Icon name="building" size={16} />
                  {c.tradeName ?? c.legalName}
                  {c.id === access.companyId ? (
                    <span className="t-push">
                      <Icon name="check" size={16} />
                    </span>
                  ) : null}
                </button>
              ))}
              <span className="t-menu-sep" />
              <Link role="menuitem" className="t-menu-item" href="/onboarding">
                <Icon name="plus" size={16} />
                شركة جديدة
              </Link>
            </div>
          ) : null}
        </div>
        <Link
          href={path.startsWith('/help') ? '/help' : `/help?from=${encodeURIComponent(path)}`}
          className="t-btn t-btn-secondary t-btn-icon"
          aria-label="المساعدة"
          title="المساعدة"
          data-tour="help"
        >
          <Icon name="help" />
        </Link>
        <Link
          href="/notifications"
          data-tour="notifications"
          className="t-btn t-btn-secondary t-btn-icon"
          style={{ position: 'relative' }}
          aria-label={unread ? `الإشعارات: ${unread} غير مقروءة` : 'الإشعارات'}
          title="الإشعارات"
        >
          <Icon name="bell" />
          {unread ? (
            <span className="t-count t-top-count" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
        </Link>
        <DensityToggle />
        <ThemeToggle />
        <div className="t-menu-anchor" ref={userRef}>
          <button
            className="t-avatar"
            type="button"
            aria-haspopup="menu"
            aria-expanded={userOpen}
            aria-label={`حسابك: ${me.user.email}`}
            onClick={() => setUserOpen((v) => !v)}
          >
            {initials(me.user.email)}
          </button>
          {userOpen ? (
            <div className="t-menu" role="menu">
              <span className="t-menu-label" dir="ltr" style={{ textAlign: 'end' }}>
                {me.user.email}
              </span>
              <Link role="menuitem" className="t-menu-item" href="/account/security">
                <Icon name="shield" size={16} />
                الأمان والأجهزة
              </Link>
              <span className="t-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="t-menu-item"
                onClick={() => void signOut()}
              >
                <Icon name="logout" size={16} />
                تسجيل الخروج
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
