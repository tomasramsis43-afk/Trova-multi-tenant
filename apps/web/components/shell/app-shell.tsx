'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { daysText, daysUntil, formatDate } from '../../lib/format';
import { journeyOf } from '../../lib/journey';
import { can, SCREENS } from '../../lib/nav';
import { SessionProvider, useSession } from '../../lib/session';
import { ETA, ZATCA } from '../e-invoicing/data';
import { EInvoicingLine } from '../journey/einvoicing-line';
import { useSetup } from '../journey/use-setup';
import { Alert, Loading } from '../ui';
import { CommandBar } from './command-bar';
import { Announcements } from './announcements';
import { TopBar } from './top-bar';
import { TabBar } from './tab-bar';
import { Tour, tourSeen } from './tour';
import { tr } from '../../lib/i18n';

const STATUS_TEXT: Record<string, string> = {
  past_due: 'انتهت فترة الاشتراك المدفوعة. جدّد الآن قبل انتهاء فترة السماح حتى لا تتوقف الشركة.',
  suspended: 'الاشتراك متوقف، لذلك يمكنك العرض والتصدير فقط. جدّد الاشتراك لتعود للعمل.',
  cancelled: 'الاشتراك ملغي، لذلك يمكنك العرض والتصدير فقط.',
};

function titleOf(path: string): string {
  let best: { href: string; title: string } | null = null;
  for (const s of SCREENS) {
    const hit = s.href === '/' ? path === '/' : path === s.href || path.startsWith(`${s.href}/`);
    if (hit && (!best || s.href.length > best.href.length)) best = s;
  }
  return best ? tr(best.title) : 'Trova';
}

function SubscriptionNotice() {
  const { access } = useSession();
  const s = access.subscription;
  if (s.status === 'trialing' && s.trialEndsAt) {
    const left = daysUntil(s.trialEndsAt);
    if (left > 5) return null;
    return (
      <Alert
        tone="warn"
        title={
          left === 0
            ? tr('تنتهي الفترة التجريبية اليوم ({date}).', { date: formatDate(s.trialEndsAt) })
            : tr('تنتهي الفترة التجريبية بعد {days} ({date}).', {
                days: daysText(left),
                date: formatDate(s.trialEndsAt),
              })
        }
      >
        {tr('اشترك قبل هذا التاريخ حتى تستمر الشركة في العمل دون توقف.')}
      </Alert>
    );
  }
  const text = STATUS_TEXT[s.status];
  return text ? <Alert tone={s.status === 'past_due' ? 'warn' : 'bad'} title={tr(text)} /> : null;
}

/** A Saudi or Egyptian company always sees that its invoices do not reach the tax authority. */
function EInvoicingNotice() {
  const { access } = useSession();
  const state = access.eInvoicing;
  if (access.mfaSetupRequired || (state !== 'off' && state !== 'test')) return null;
  const system = access.company.countryCode === 'EG' ? ETA : ZATCA;
  const canOpen =
    can(access, 'e_invoicing.documents.view') && access.modules.includes('e_invoicing');
  if (!canOpen && !can(access, 'sales.invoices.view')) return null;
  return (
    <Alert
      tone="warn"
      title={
        state === 'off'
          ? tr('الفوترة الإلكترونية متوقفة: فواتيرك لا تُرسل إلى {system}.', {
              system: tr(system.name),
            })
          : tr('الفوترة الإلكترونية في وضع التجربة: فواتيرك لا تصل إلى {system} فعليًا.', {
              system: tr(system.short),
            })
      }
    >
      {canOpen ? <Link href="/settings/e-invoicing">{tr('فتح الفوترة الإلكترونية')}</Link> : null}
    </Alert>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { me, access } = useSession();
  const [unread, setUnread] = useState(0);
  const journey = access.mfaSetupRequired ? null : journeyOf(access.company.sector);
  // With a road, the tour waits until the first steps are done; only then is it worth asking.
  const setup = useSetup(journey !== null && path === '/' && !tourSeen(me.user.id));
  const tourNow = path === '/' && (journey === null || setup.data?.complete === true);
  const findsInMore = journey !== null && path === '/sections';

  useEffect(() => {
    if (access.mfaSetupRequired) return;
    let stop = false;
    const tick = () =>
      api<{ unreadCount: number }>('/v1/notifications?unread=true&limit=1')
        .then((r) => !stop && setUnread(r.unreadCount))
        .catch(() => undefined);
    void tick();
    const id = window.setInterval(tick, 60_000);
    const onRead = () => void tick();
    window.addEventListener('trova:notifications-changed', onRead);
    return () => {
      stop = true;
      window.clearInterval(id);
      window.removeEventListener('trova:notifications-changed', onRead);
    };
  }, [access.mfaSetupRequired, access.companyId]);

  const title = titleOf(path);
  useEffect(() => {
    document.title = title === 'Trova' ? title : `${title} | Trova`;
  }, [title]);

  return (
    <>
      <TopBar unread={unread} />
      <main className={journey ? 't-page t-page-tabs' : 't-page'} id="main">
        {findsInMore ? (
          <div className="t-journey-cmd is-inline">
            <CommandBar />
          </div>
        ) : null}
        <Announcements companyId={access.companyId} />
        {access.support ? (
          <Alert tone="warn" title={tr('وضع الدعم: اطلاع فقط على بيانات هذه الشركة.')} />
        ) : null}
        <SubscriptionNotice />
        {/* A company with a road hears it quietly, and on the home page below its first steps. */}
        {journey === null ? <EInvoicingNotice /> : path === '/' ? null : <EInvoicingLine />}
        {children}
      </main>
      {access.mfaSetupRequired ? null : (
        <>
          {findsInMore ? null : journey ? (
            <div className="t-journey-cmd">
              <CommandBar />
            </div>
          ) : (
            <CommandBar />
          )}
          {journey ? <TabBar /> : null}
          <Tour userId={me.user.id} auto={tourNow} journey={journey !== null} />
        </>
      )}
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider
      fallback={<Loading label={tr('جارٍ فتح Trova')} />}
      failed={(retry) => (
        <main className="t-auth">
          <section className="t-auth-card">
            <Alert tone="bad" title={tr('تعذّر الاتصال بالخادم.')}>
              {tr('تحقق من الإنترنت ثم أعد المحاولة.')}
            </Alert>
            <button type="button" className="t-btn t-btn-primary t-btn-lg" onClick={retry}>
              {tr('إعادة المحاولة')}
            </button>
            <Link href="/login">{tr('تسجيل الدخول من جديد')}</Link>
          </section>
        </main>
      )}
    >
      <Shell>{children}</Shell>
    </SessionProvider>
  );
}
