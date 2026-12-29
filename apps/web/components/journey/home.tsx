'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { add, compare, sub } from '@trova/money';
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { api } from '../../lib/api';
import { headline, money, type CashTimeline } from '../../lib/cash-timeline';
import { currencyLabel } from '../../lib/format';
import { journeyOf } from '../../lib/journey';
import { today } from '../../lib/ledger';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { CashList } from '../home/cash-list';
import { Figures, type Summary } from '../home/figures';
import { Timeline } from '../home/timeline';
import { PHONE, useMedia } from '../home/use-media';
import { SHOP, type OrderList, type OrderRow, type SettingsReply } from '../shop-admin/data';
import { Alert, Loading } from '../ui';
import { BalanceFigure } from './balance-figure';
import { EInvoicingLine } from './einvoicing-line';
import { mayReceive } from './may-receive';
import { OpeningMoney } from './opening-money';
import { SetupChecklist } from './setup-checklist';
import { ShiftFloat } from './shift-float';
import { ShopLink } from './shop-link';
import { Tasks } from './tasks';
import { TwoStepLine } from './two-step-line';
import { useSetup } from './use-setup';
import { tr } from '../../lib/i18n';

// Opened by a click only, so their code waits for it.
const LimitDialog = dynamic(() => import('../home/limit-dialog').then((m) => m.LimitDialog), {
  ssr: false,
});
const QuickOrder = dynamic(() => import('./quick-order').then((m) => m.QuickOrder), {
  ssr: false,
});
const QuickReceive = dynamic(() => import('./quick-receive').then((m) => m.QuickReceive), {
  ssr: false,
});
const BookDialog = dynamic(() => import('../clinic/book-dialog').then((m) => m.BookDialog), {
  ssr: false,
});

interface Cash {
  timeline: CashTimeline | null;
  summary: Summary | null;
}

/** «اليوم» for a company with a road: first steps, the cash, what to do, then the path. */
export function JourneyHome({ reports }: { reports: boolean }) {
  const { access } = useSession();
  const router = useRouter();
  const phone = useMedia(PHONE);
  const setup = useSetup(true);
  const [cash, setCash] = useState<Cash | null>(null);
  const [editing, setEditing] = useState(false);
  const [producing, setProducing] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [booking, setBooking] = useState(false);
  const factory = journeyOf(access.company.sector)?.kind === 'factory';
  const online =
    journeyOf(access.company.sector)?.kind === 'online' &&
    access.modules.includes('shop') &&
    can(access, 'shop.orders.view');
  const [shop, setShop] = useState<{
    fresh: OrderRow[];
    count: number;
    slug: string | null;
  } | null>(null);

  useEffect(() => {
    if (!online) return;
    let stop = false;
    Promise.all([
      api<OrderList>(`${SHOP}/orders?status=new&limit=200`),
      can(access, 'shop.settings.manage')
        ? api<SettingsReply>(`${SHOP}/settings`).then(
            (r) => (r.settings?.isOpen && r.sitePublished ? r.siteSlug : null),
            () => null,
          )
        : null,
    ]).then(
      ([orders, slug]) =>
        !stop && setShop({ fresh: orders.rows, count: orders.counts.new ?? 0, slug }),
      () => !stop && setShop(null),
    );
    return () => {
      stop = true;
    };
    // The first steps reload the setup, and the shop may have just opened.
  }, [online, access.companyId, setup.data?.complete]);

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
      <div className="t-today-top">
        <div className="t-today-lead">
          {summary ? (
            <section className="t-journey-hero">
              <p>{tr('الرصيد النقدي اليوم')}</p>
              <strong>
                <BalanceFigure value={summary.cash} /> {currencyLabel(access.company.baseCurrency)}
              </strong>
              {['retail', 'restaurant', 'service'].includes(
                journeyOf(access.company.sector)?.kind ?? '',
              ) && summary.salesCountToday !== undefined ? (
                <p>
                  {tr('بعت اليوم بمبلغ {amount} قبل الضريبة في {n} فاتورة', {
                    amount: money(summary.salesToday),
                    n: summary.salesCountToday,
                  })}
                </p>
              ) : null}
              {shop ? (
                <p>
                  {shop.count === 0
                    ? tr('لا طلبات جديدة من المتجر')
                    : shop.count > shop.fresh.length
                      ? tr('{n} طلبات جديدة', { n: shop.count })
                      : shop.count === 1
                        ? tr('طلب جديد بـ {amount}', { amount: money(shop.fresh[0]!.total) })
                        : tr('{n} طلبات جديدة بـ {amount}', {
                            n: shop.count,
                            amount: money(add('0', ...shop.fresh.map((o) => o.total))),
                          })}
                </p>
              ) : null}
              <p>
                {compare(summary.receivable, '0') < 0
                  ? // Returned goods already paid for: the shop owes the buyer until it pays back.
                    tr('أرصدة دائنة للعملاء {credit}، ومستحق للموردين {payable}', {
                      credit: money(sub('0', summary.receivable)),
                      payable: money(summary.payable),
                    })
                  : tr('مستحق على العملاء {receivable}، ومستحق للموردين {payable}', {
                      receivable: money(summary.receivable),
                      payable: money(summary.payable),
                    })}
              </p>
              {summary.retentionHeld && compare(summary.retentionHeld, '0') > 0 ? (
                <p>
                  {tr('ولك أيضًا {held} محتجزة لدى العملاء حتى تسليم الأعمال', {
                    held: money(summary.retentionHeld),
                  })}
                </p>
              ) : null}
            </section>
          ) : reports ? (
            <Alert tone="warn" title={tr('تعذّر تحميل أرقام اليوم.')} />
          ) : null}
          {summary?.floatGap ? (
            <ShiftFloat gap={summary.floatGap} onDone={() => void load()} />
          ) : null}
          {summary && compare(summary.cash, '0') < 0 ? (
            <OpeningMoney onDone={() => void load()} />
          ) : null}
          {head && (head.kind === 'below' || head.kind === 'breaks') ? (
            <Alert tone="warn" title={head.title} />
          ) : null}
          {factory &&
          access.subscription.writable &&
          access.modules.includes('manufacturing') &&
          canCompany(access, 'manufacturing.orders.manage') &&
          canCompany(access, 'manufacturing.recipes.view') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setProducing(true)}
            >
              {tr('أمر إنتاج جديد')}
            </button>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'restaurant' &&
          access.modules.includes('restaurant') &&
          can(access, 'restaurant.orders.manage') ? (
            <Link className="t-btn t-btn-primary" href="/restaurant">
              {tr('طلب جديد', undefined, 'table')}
            </Link>
          ) : journeyOf(access.company.sector)?.kind === 'restaurant' &&
            access.modules.includes('pos') &&
            can(access, 'pos.sales.create') ? (
            // Someone who only takes the money: the till is the job.
            <Link className="t-btn t-btn-primary" href="/pos">
              {tr('افتح الكاشير')}
            </Link>
          ) : journeyOf(access.company.sector)?.kind === 'restaurant' &&
            access.modules.includes('restaurant') &&
            can(access, 'restaurant.kitchen.manage') ? (
            <Link className="t-btn t-btn-primary" href="/kitchen">
              {tr('شاشة المطبخ')}
            </Link>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'service' &&
          access.subscription.writable &&
          mayReceive(access) ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setReceiving(true)}
            >
              {tr('استلام جهاز')}
            </button>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'clinic' &&
          access.subscription.writable &&
          access.modules.includes('clinic') &&
          canCompany(access, 'clinic.appointments.manage') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setBooking(true)}>
              {tr('حجز موعد')}
            </button>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'property' &&
          access.modules.includes('real_estate') &&
          can(access, 'realestate.collect') ? (
            <Link className="t-btn t-btn-primary" href="/realestate/due">
              {tr('تحصيل دفعة')}
            </Link>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'lodging' &&
          access.modules.includes('hotel') &&
          can(access, 'hotel.reservations.manage') ? (
            <Link className="t-btn t-btn-primary" href="/hotel">
              {tr('حجز جديد')}
            </Link>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'education' &&
          access.modules.includes('school') &&
          can(access, 'school.collect') ? (
            <Link className="t-btn t-btn-primary" href="/school/due">
              {tr('تحصيل رسوم')}
            </Link>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'transport' &&
          access.modules.includes('fleet') &&
          can(access, 'fleet.trips.view') &&
          can(access, 'fleet.trips.manage') ? (
            <Link className="t-btn t-btn-primary" href="/fleet">
              {tr('رحلة جديدة')}
            </Link>
          ) : null}
          {journeyOf(access.company.sector)?.kind === 'rental' &&
          access.modules.includes('fleet') &&
          can(access, 'fleet.rentals.view') &&
          can(access, 'fleet.rentals.manage') ? (
            <Link className="t-btn t-btn-primary" href="/fleet/rentals">
              {tr('حجز جديد')}
            </Link>
          ) : null}
          {shop?.slug ? <ShopLink slug={shop.slug} /> : null}
        </div>
        <Tasks timeline={timeline} />
      </div>
      {booking ? (
        <BookDialog onClose={() => setBooking(false)} onSaved={() => router.push('/clinic')} />
      ) : null}
      {receiving ? <QuickReceive onClose={() => setReceiving(false)} /> : null}
      {producing ? <QuickOrder onClose={() => setProducing(false)} /> : null}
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
          {timeline.safeLimit === null
            ? tr('تحديد الحد الأدنى للسيولة')
            : tr('تعديل الحد الأدنى للسيولة')}
        </button>
      ) : null}
      {summary ? (
        <Figures
          summary={summary}
          noProfit={journeyOf(access.company.sector)?.kind === 'service'}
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
