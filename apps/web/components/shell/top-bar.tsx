'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useDensity, useTheme } from '../../app/theme-toggle';
import { messageFor } from '../../lib/errors';
import { isEn } from '../../lib/i18n';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';
import { Logo } from '../logo';
import { LanguageSwitch } from './language-switch';
import { SectionsNav } from './sections-nav';
import { tr } from '../../lib/i18n';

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

export function TopBar({ unread }: { unread: number }) {
  const { me, access, switchCompany, signOut } = useSession();
  const path = usePathname();
  const { dark, toggle: toggleTheme } = useTheme();
  const { compact, toggle: toggleDensity } = useDensity();
  const helpHref = path.startsWith('/help') ? '/help' : `/help?from=${encodeURIComponent(path)}`;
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
      <div className="t-top-start">
        <Link className="t-brand" href="/" aria-label={tr('Trova: اليوم')}>
          <Logo />
          <span>Trova</span>
        </Link>
        <div className="t-menu-anchor" ref={companyRef} data-tour="company">
          <button
            className="t-ctx"
            type="button"
            aria-haspopup="menu"
            aria-expanded={companyOpen}
            aria-label={tr('الشركة الحالية: {name}. تبديل الشركة', { name })}
            onClick={() => setCompanyOpen((v) => !v)}
          >
            <span className="t-ctx-name">{name}</span>
            <Icon name="chevron" size={14} />
          </button>
          {companyOpen ? (
            <div className="t-menu" role="menu">
              <span className="t-menu-label">{tr('شركاتك')}</span>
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
                {tr('شركة جديدة')}
              </Link>
            </div>
          ) : null}
        </div>
      </div>
      {access.mfaSetupRequired ? null : <SectionsNav />}
      <div className="t-top-end">
        <Link
          href={helpHref}
          className="t-toplink t-desk-only"
          aria-label={tr('المساعدة')}
          data-tour="help"
        >
          {tr('مساعدة')}
        </Link>
        <Link
          href="/notifications"
          data-tour="notifications"
          className="t-toplink"
          aria-label={unread ? tr('الإشعارات: {n} غير مقروءة', { n: unread }) : tr('الإشعارات')}
        >
          <span className="t-desk-only">{tr('الإشعارات')}</span>
          <span className="t-phone-only">
            <Icon name="bell" />
          </span>
          {unread ? (
            <b className="t-toplink-n" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </b>
          ) : null}
        </Link>
        <div className="t-menu-anchor" ref={userRef}>
          <button
            className="t-avatar"
            type="button"
            aria-haspopup="menu"
            aria-expanded={userOpen}
            aria-label={tr('حسابك: {email}', { email: me.user.email })}
            onClick={() => setUserOpen((v) => !v)}
          >
            {initials(me.user.email)}
          </button>
          {userOpen ? (
            <div className="t-menu" role="menu">
              <span
                className="t-menu-label"
                dir="ltr"
                style={{ textAlign: isEn() ? 'start' : 'end' }}
              >
                {me.user.email}
              </span>
              <Link role="menuitem" className="t-menu-item" href="/account/security">
                <Icon name="shield" size={16} />
                {tr('الأمان والأجهزة')}
              </Link>
              <Link role="menuitem" className="t-menu-item t-phone-only" href={helpHref}>
                <Icon name="help" size={16} />
                {tr('المساعدة')}
              </Link>
              <span className="t-menu-sep" />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={dark}
                className="t-menu-item"
                onClick={toggleTheme}
              >
                <Icon name="moon" size={16} />
                {tr('الوضع الداكن')}
                {dark ? (
                  <span className="t-push">
                    <Icon name="check" size={16} />
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={compact}
                className="t-menu-item"
                onClick={toggleDensity}
              >
                <Icon name="board" size={16} />
                {tr('جداول مضغوطة')}
                {compact ? (
                  <span className="t-push">
                    <Icon name="check" size={16} />
                  </span>
                ) : null}
              </button>
              <LanguageSwitch userId={me.user.id} />
              <span className="t-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="t-menu-item"
                onClick={() => void signOut()}
              >
                <Icon name="logout" size={16} />
                {tr('تسجيل الخروج')}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {error ? (
        <span className="t-error" role="alert">
          {error}
        </span>
      ) : null}
    </header>
  );
}
