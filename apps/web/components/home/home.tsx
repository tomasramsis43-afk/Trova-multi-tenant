'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { api, ApiError } from '../../lib/api';
import { headline, money, type CashTimeline } from '../../lib/cash-timeline';
import { messageFor } from '../../lib/errors';
import { currencyLabel, daysText, daysUntil, formatDate } from '../../lib/format';
import { journeyOf } from '../../lib/journey';
import { today } from '../../lib/ledger';
import { can, canSee, SCREENS, visibleScreens } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { JourneyHome } from '../journey/home';
import { TwoStepLine } from '../journey/two-step-line';
import { Alert, Loading } from '../ui';
import { CashList } from './cash-list';
import { Decisions } from './decisions';
import { Figures, type Summary } from './figures';
import { Timeline } from './timeline';
import { PHONE, useMedia } from './use-media';
import { tr } from '../../lib/i18n';

// Opened by a click only, so its code waits for it.
const LimitDialog = dynamic(() => import('./limit-dialog').then((m) => m.LimitDialog), {
  ssr: false,
});

/** The shell speaks near the end of a trial and for a stopped subscription; this covers the rest. */
function SubscriptionLine() {
  const { access } = useSession();
  const s = access.subscription;
  if (s.status === 'trialing' && s.trialEndsAt) {
    const left = daysUntil(s.trialEndsAt);
    if (left <= 5) return null;
    return (
      <p className="t-today-note">
        {tr('الفترة التجريبية تنتهي {date}، بعد {days}.', {
          date: formatDate(s.trialEndsAt),
          days: daysText(left),
        })}
      </p>
    );
  }
  if (s.writable || ['past_due', 'suspended', 'cancelled'].includes(s.status)) return null;
  return <p className="t-today-note">{tr('يمكنك العرض والتصدير فقط.')}</p>;
}

/** Without the reports: a welcome and the way to the screens this user works on. */
function Welcome() {
  const { access } = useSession();
  const shortcuts = visibleScreens(access)
    .filter((s) => !['home', 'account', 'approvals'].includes(s.group))
    .slice(0, 6);
  return (
    <>
      <h1 className="t-today-h">
        {tr('أهلًا بك في {company}.', {
          company: access.company.tradeName ?? access.company.legalName,
        })}
      </h1>
      <SubscriptionLine />
      <Decisions />
      {shortcuts.length ? (
        <nav className="t-shortcuts" aria-label={tr('اختصارات')}>
          {shortcuts.map((s) => (
            <Link key={s.id} href={s.href}>
              {tr(s.title)}
            </Link>
          ))}
        </nav>
      ) : (
        <p className="t-muted">{tr('اطلب من مالك الشركة صلاحية الأقسام التي تعمل عليها.')}</p>
      )}
    </>
  );
}

/** The first thing to record in a company with no money movement yet. */
function NextStep() {
  const { access } = useSession();
  const step = (
    [
      ['sales-invoices', '/sales/invoices/new', 'sales.invoices.create', tr('سجّل أول فاتورة')],
      ['journal-new', '/accounting/journal/new', 'accounting.journal.create', tr('سجّل أول قيد')],
    ] as const
  ).find(
    ([id, , permission]) =>
      can(access, permission) &&
      canSee(
        SCREENS.find((s) => s.id === id)!,
        access,
      ),
  );
  if (!step) return null;
  return (
    <div>
      <Link className="t-btn t-btn-primary" href={step[1]}>
        {step[3]}
      </Link>
    </div>
  );
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  // `timeline` is null when the server is older than this page.
  | { kind: 'ready'; timeline: CashTimeline | null; summary: Summary | null };

function Money() {
  const { access } = useSession();
  const phone = useMedia(PHONE);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const date = today();
    const [timeline, summary] = await Promise.allSettled([
      api<CashTimeline>(`/v1/accounting/reports/cash-timeline?date=${date}`),
      api<Summary>(`/v1/accounting/reports/summary?date=${date}`),
    ]);
    const older =
      timeline.status === 'rejected' &&
      timeline.reason instanceof ApiError &&
      timeline.reason.status === 404;
    if (timeline.status === 'rejected' && !older) {
      return setState({ kind: 'error', message: messageFor(timeline.reason) });
    }
    setState({
      kind: 'ready',
      timeline: timeline.status === 'fulfilled' ? timeline.value : null,
      summary: summary.status === 'fulfilled' && summary.value?.cash ? summary.value : null,
    });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') return <Loading />;
  if (state.kind === 'error') {
    return (
      <>
        <h1 className="t-today-h">{tr('تعذّر تحميل مسار التدفق النقدي.')}</h1>
        <Alert tone="bad" title={state.message} />
        <div>
          <button type="button" className="t-btn t-btn-primary" onClick={() => void load()}>
            {tr('إعادة المحاولة')}
          </button>
        </div>
        <Decisions />
      </>
    );
  }

  const { timeline, summary } = state;
  const head = timeline ? headline(timeline) : null;
  const mayLimit = access.subscription.writable && can(access, 'accounting.accounts.manage');
  return (
    <>
      <header className="t-today-head">
        <h1 className="t-today-h">
          {head
            ? head.title
            : summary
              ? tr('رصيدك النقدي اليوم {money} {currency}.', {
                  money: money(summary.cash),
                  currency: currencyLabel(access.company.baseCurrency),
                })
              : tr('أهلًا بك في {company}.', {
                  company: access.company.tradeName ?? access.company.legalName,
                })}
        </h1>
        {head?.detail ? <p className="t-today-sub">{head.detail}</p> : null}
        {timeline && mayLimit ? (
          <button type="button" className="t-linkbtn" onClick={() => setEditing(true)}>
            {timeline.safeLimit === null
              ? tr('تحديد الحد الأدنى للسيولة')
              : tr('تعديل الحد الأدنى للسيولة')}
          </button>
        ) : null}
      </header>
      <SubscriptionLine />
      {head?.kind === 'empty' ? <NextStep /> : null}
      {timeline && head?.kind !== 'empty' ? (
        phone ? (
          <>
            <CashList data={timeline} access={access} />
            <Decisions />
          </>
        ) : (
          <Timeline data={timeline} access={access}>
            <Decisions />
          </Timeline>
        )
      ) : (
        <Decisions />
      )}
      {summary ? <Figures summary={summary} /> : null}
      {editing && timeline ? (
        <LimitDialog
          current={timeline.safeLimit}
          onClose={() => setEditing(false)}
          onSaved={(safeLimit) => {
            setEditing(false);
            setState({ kind: 'ready', summary, timeline: { ...timeline, safeLimit } });
          }}
        />
      ) : null}
    </>
  );
}

export function Home() {
  const { access } = useSession();
  const reports = can(access, 'accounting.reports.view') && access.modules.includes('accounting');
  if (journeyOf(access.company.sector)) return <JourneyHome reports={reports} />;
  return (
    <>
      <TwoStepLine />
      {reports ? <Money /> : <Welcome />}
    </>
  );
}
