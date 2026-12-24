'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { headline, money, type CashTimeline } from '../../lib/cash-timeline';
import { currencyLabel, formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { CashList } from '../home/cash-list';
import { Figures, type Summary } from '../home/figures';
import { LimitDialog } from '../home/limit-dialog';
import { Timeline } from '../home/timeline';
import { PHONE, useMedia } from '../home/use-media';
import { Alert, Loading } from '../ui';
import { EInvoicingLine } from './einvoicing-line';
import { SetupChecklist } from './setup-checklist';
import { Tasks } from './tasks';
import { useSetup } from './use-setup';
import { tr } from '../../lib/i18n';

interface Cash {
  timeline: CashTimeline | null;
  summary: Summary | null;
}

function TwoStepLine() {
  const { me, access } = useSession();
  if (!access.mfaDueAt || me.user.mfaEnabled) return null;
  return (
    <p className="t-slim">
      <Link href="/account/security">
        {tr('احمِ حسابك قبل {date}', { date: formatDate(access.mfaDueAt.slice(0, 10)) })}
      </Link>
    </p>
  );
}

/** «اليوم» for a company with a road: first steps, the cash, what to do, then the path. */
export function JourneyHome({ reports }: { reports: boolean }) {
  const { access } = useSession();
  const phone = useMedia(PHONE);
  const setup = useSetup(true);
  const [cash, setCash] = useState<Cash | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    if (!reports) return setCash({ timeline: null, summary: null });
    const date = today();
    const [timeline, summary] = await Promise.allSettled([
      api<CashTimeline>(`/v1/accounting/reports/cash-timeline?date=${date}`),
      api<Summary>(`/v1/accounting/reports/summary?date=${date}`),
    ]);
    setCash({
      timeline: timeline.status === 'fulfilled' ? timeline.value : null,
      summary: summary.status === 'fulfilled' && summary.value?.cash ? summary.value : null,
    });
  }, [reports, access.companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!cash) return <Loading />;
  const { timeline, summary } = cash;
  const head = timeline ? headline(timeline) : null;
  const mayLimit = access.subscription.writable && can(access, 'accounting.accounts.manage');
  return (
    <>
      <h1 className="t-sr">{tr('اليوم')}</h1>
      {setup.data ? <SetupChecklist setup={setup.data} onChange={setup.reload} /> : null}
      <EInvoicingLine />
      <TwoStepLine />
      {summary ? (
        <section className="t-journey-hero">
          <p>{tr('معك اليوم')}</p>
          <strong>
            <span className="t-num">{money(summary.cash)}</span>{' '}
            {currencyLabel(access.company.baseCurrency)}
          </strong>
          <p>
            {tr('لك {receivable} عند العملاء، وعليك {payable} للموردين', {
              receivable: money(summary.receivable),
              payable: money(summary.payable),
            })}
          </p>
        </section>
      ) : reports ? (
        <Alert tone="warn" title={tr('تعذّر تحميل أرقام اليوم.')} />
      ) : null}
      {head && (head.kind === 'below' || head.kind === 'breaks') ? (
        <Alert tone="warn" title={head.title} />
      ) : null}
      <Tasks timeline={timeline} />
      {timeline && head?.kind !== 'empty' ? (
        phone ? (
          <CashList data={timeline} access={access} />
        ) : (
          <Timeline data={timeline} access={access}>
            {null}
          </Timeline>
        )
      ) : null}
      {timeline && mayLimit ? (
        <button type="button" className="t-linkbtn" onClick={() => setEditing(true)}>
          {timeline.safeLimit === null ? tr('اضبط حدك الآمن') : tr('غيّر حدك الآمن')}
        </button>
      ) : null}
      {summary ? (
        <Figures
          summary={summary}
          projectProfit={
            access.modules.includes('projects') ? summary.projects?.monthProfit : undefined
          }
        />
      ) : null}
      {editing && timeline ? (
        <LimitDialog
          current={timeline.safeLimit}
          onClose={() => setEditing(false)}
          onSaved={(safeLimit) => {
            setEditing(false);
            setCash({ summary, timeline: { ...timeline, safeLimit } });
          }}
        />
      ) : null}
    </>
  );
}
