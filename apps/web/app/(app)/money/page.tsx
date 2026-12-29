'use client';

import { compare, mul, round, sub } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { Messages, Segments, useLoad, useMoney } from '../../../components/sales/common';
import type { Summary } from '../../../components/home/figures';
import { BalanceFigure } from '../../../components/journey/balance-figure';
import { OpeningMoney } from '../../../components/journey/opening-money';
import { IncomePanel } from '../../../components/real-estate/income-panel';
import type { RecipeRow } from '../../../components/manufacturing/data';
import { Empty, Loading } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { currencyLabel } from '../../../lib/format';
import { journeyOf } from '../../../lib/journey';
import { today } from '../../../lib/ledger';
import { can, canCompany } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

interface Profit {
  rows: {
    id: string;
    code: string;
    name: string;
    revenue: string;
    cost: string;
    profit: string;
  }[];
  totals: { revenue: string; cost: string; profit: string };
}

interface Owing {
  partyId: string;
  name: string;
  balance: string;
}

type Period = 'month' | 'all';

/** A loss is said in words, not only shown in another colour. */
function outcome(profit: string, money: (v: string) => string): string {
  return compare(profit, '0') < 0
    ? tr('خسارة {amount}', { amount: money(sub('0', profit)) })
    : tr('ربح {amount}', { amount: money(profit) });
}

function ProjectProfit() {
  const { money, currency } = useMoney();
  const [period, setPeriod] = useState<Period>('month');
  // No dates: all time.
  const range = period === 'month' ? `?from=${today().slice(0, 8)}01&to=${today()}` : '';
  const found = useLoad(
    () =>
      api<Profit>(`/v1/projects/profit${range}`).then(
        (p) => ({ range, p }),
        (err: unknown) => {
          // A server without the report yet.
          if (err instanceof ApiError && err.status === 404) return { range, p: null };
          throw err;
        },
      ),
    range,
  );
  const report = found.data?.range === range ? found.data.p : undefined;
  if (report === null) return null;
  // Bar lengths only: these numbers are pixels, never amounts.
  const widest = Math.max(
    1,
    ...(report?.rows ?? []).map((r) => Math.max(Number(r.revenue), Number(r.cost))),
  );

  return (
    <section className="t-panel" aria-labelledby="h-profit">
      <div className="t-panel-b t-stack">
        <h2 id="h-profit">{tr('ربح كل مشروع')}</h2>
        <Segments<Period>
          label={tr('الفترة')}
          value={period}
          onChange={setPeriod}
          options={[
            ['month', tr('هذا الشهر')],
            ['all', tr('كل المدة')],
          ]}
        />
        <Messages error={found.error} />
        {report ? (
          <p>
            <b className="t-num">{outcome(report.totals.profit, money)}</b>{' '}
            {currencyLabel(currency)}
          </p>
        ) : null}
      </div>
      {!report ? (
        found.error ? null : (
          <Loading />
        )
      ) : report.rows.length === 0 ? (
        <Empty title={tr('لا توجد أرقام للمشاريع في هذه الفترة')} icon="info" />
      ) : (
        <ul className="t-cards">
          {report.rows.map((r) => {
            const loss = compare(r.profit, '0') < 0;
            const width = (Math.max(Number(r.revenue), Number(r.cost)) / widest) * 100;
            return (
              <li key={r.id}>
                <span className="t-row">
                  <Link href={`/projects/${r.id}`}>{r.name}</Link>
                  <b className="t-num">{outcome(r.profit, money)}</b>
                </span>
                <small className="t-muted">
                  {tr('دخل {revenue}، وصُرف {cost}', {
                    revenue: money(r.revenue),
                    cost: money(r.cost),
                  })}
                </small>
                <div className={`t-profit-bar${loss ? ' is-loss' : ''}`} aria-hidden="true">
                  <i style={{ width: `${Math.max(0, width)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface TradeRow {
  id: string;
  name: string;
  qty: string | null;
  net: string;
  cost: string | null;
  profit: string | null;
  /** Missing on an older server. */
  isStocked?: boolean;
}

/** «إيه اللي بيكسّبك أكتر»: this month, what each item left after what it cost. */
function ItemProfit({ factory = false, online = false }: { factory?: boolean; online?: boolean }) {
  const { money, currency } = useMoney();
  const from = `${today().slice(0, 8)}01`;
  const found = useLoad(
    () =>
      api<{ rows: TradeRow[]; total: TradeRow }>(
        `/v1/accounting/reports/trade?side=sales&by=item&from=${from}&to=${today()}`,
      ),
    from,
  );
  const report = found.data;
  const rows = [...(report?.rows ?? [])]
    .sort((a, b) => compare(b.profit ?? '0', a.profit ?? '0'))
    .slice(0, 10);
  const widest = Math.max(1, ...rows.map((r) => Number(r.net)));
  // Sold with nothing bought against it: the profit shown is too high.
  const uncosted = (report?.rows ?? []).some(
    (r) => r.isStocked && compare(r.net, '0') > 0 && compare(r.cost ?? '0', '0') === 0,
  );
  return (
    <section className="t-panel" aria-labelledby="h-earns">
      <div className="t-panel-b t-stack">
        <h2 id="h-earns">{factory ? tr('ربح كل منتج') : tr('الأعلى ربحًا')}</h2>
        <p className="t-muted">
          {factory
            ? tr('هذا الشهر، بعد المواد الخام والأجور')
            : online
              ? tr('هذا الشهر، بعد تكلفة الشراء. أجرة شركة الشحن لا تُخصم هنا، سجّلها مصروفًا.')
              : tr('هذا الشهر، بعد تكلفة الشراء')}
        </p>
        <Messages error={found.error} />
        {report && rows.length ? (
          <p>
            <b className="t-num">{outcome(report.total.profit ?? '0', money)}</b>{' '}
            {currencyLabel(currency)}
          </p>
        ) : null}
        {uncosted ? (
          <p className="t-hint">
            {factory
              ? tr('بعض المنتجات بلا تكلفة. أنتجها بأمر إنتاج ليظهر الربح الحقيقي.')
              : tr('بعض الأصناف بلا تكلفة شراء. سجّل مشترياتها ليظهر الربح الحقيقي.')}
          </p>
        ) : null}
      </div>
      {!report ? (
        found.error ? null : (
          <Loading />
        )
      ) : rows.length === 0 ? (
        <Empty title={tr('لا توجد مبيعات هذا الشهر')} icon="info" />
      ) : (
        <ul className="t-cards">
          {rows.map((r) => {
            const profit = r.profit ?? '0';
            return (
              <li key={r.id}>
                <span className="t-row">
                  <span>{r.name}</span>
                  <b className="t-num">{outcome(profit, money)}</b>
                </span>
                <small className="t-muted">
                  {tr('دخل {revenue}، وصُرف {cost}', {
                    revenue: money(r.net),
                    cost: money(r.cost ?? '0'),
                  })}
                </small>
                <div
                  className={`t-profit-bar${compare(profit, '0') < 0 ? ' is-loss' : ''}`}
                  aria-hidden="true"
                >
                  <i style={{ width: `${Math.max(0, (Number(r.net) / widest) * 100)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * «كل صنف بيكسب كام»: what a dish sold for less what its recipe takes. The stock a sale takes is
 * booked on the ingredients, not on the dish, so the dish's cost is worked out from the recipe at
 * today's prices.
 */
function DishProfit() {
  const { money, currency } = useMoney();
  const { access } = useSession();
  const costs =
    canCompany(access, 'manufacturing.recipes.view') &&
    canCompany(access, 'manufacturing.costs.view');
  const from = `${today().slice(0, 8)}01`;
  const found = useLoad(async () => {
    const [trade, recipes] = await Promise.all([
      api<{ rows: TradeRow[]; total: TradeRow }>(
        `/v1/accounting/reports/trade?side=sales&by=item&from=${from}&to=${today()}`,
      ),
      costs
        ? api<RecipeRow[]>('/v1/manufacturing/recipes').catch(() => [] as RecipeRow[])
        : Promise.resolve([] as RecipeRow[]),
    ]);
    return {
      trade,
      unit: new Map(recipes.filter((r) => r.isActive).map((r) => [r.item.id, r.unitCost])),
    };
  }, `${from}:${costs}`);
  const data = found.data;
  // Sold dishes only: the ingredients they took out have no sales of their own.
  const rows = (data?.trade.rows ?? [])
    .filter((r) => compare(r.net, '0') > 0)
    .map((r) => {
      // Kept in stock (a bottle of water): the sale booked its real cost on it.
      if (r.isStocked) return r;
      const each = data!.unit.get(r.id);
      const cost = each != null && r.qty !== null ? round(mul(r.qty, each), 2) : null;
      return { ...r, cost, profit: cost === null ? null : sub(r.net, cost) };
    })
    .sort((a, b) => compare(b.profit ?? b.net, a.profit ?? a.net))
    .slice(0, 10);
  const widest = Math.max(1, ...rows.map((r) => Number(r.net)));
  return (
    <section className="t-panel" aria-labelledby="h-earns">
      <div className="t-panel-b t-stack">
        <h2 id="h-earns">{tr('ربح كل صنف')}</h2>
        <p className="t-muted">{tr('هذا الشهر، والتكلفة محسوبة من المكونات بأسعار اليوم')}</p>
        <Messages error={found.error} />
        {data && rows.length ? (
          <p>
            <b className="t-num">{outcome(data.trade.total.profit ?? '0', money)}</b>{' '}
            {currencyLabel(currency)} {tr('من كل المبيعات')}
          </p>
        ) : null}
        {rows.some((r) => r.cost === null) ? (
          <p className="t-hint">
            {costs
              ? tr('لا يظهر ربح الأصناف التي بلا مكونات أو بلا سعر شراء لموادها الخام.')
              : tr('تُحسب تكلفة الطبق من مكوناته، ولا تسمح صلاحيات حسابك بعرضها.')}
          </p>
        ) : null}
      </div>
      {!data ? (
        found.error ? null : (
          <Loading />
        )
      ) : rows.length === 0 ? (
        <Empty title={tr('لا توجد مبيعات هذا الشهر')} icon="info" />
      ) : (
        <ul className="t-cards">
          {rows.map((r) => (
            <li key={r.id}>
              <span className="t-row">
                <span>{r.name}</span>
                <b className="t-num">
                  {r.profit !== null ? outcome(r.profit, money) : costs ? tr('بلا تكلفة') : null}
                </b>
              </span>
              <small className="t-muted">
                {r.cost === null
                  ? tr('دخل {revenue}', { revenue: money(r.net) })
                  : tr('دخل {revenue}، وصُرف {cost}', {
                      revenue: money(r.net),
                      cost: money(r.cost),
                    })}
              </small>
              <div
                className={`t-profit-bar${r.profit !== null && compare(r.profit, '0') < 0 ? ' is-loss' : ''}`}
                aria-hidden="true"
              >
                <i style={{ width: `${Math.max(0, (Number(r.net) / widest) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface JobRow {
  id: string;
  title: string;
  device: string;
  revenue: string | null;
  cost: string;
  profit: string | null;
}

interface Jobs {
  rows: JobRow[];
  totals: { revenue: string; cost: string; profit: string };
  notBilled: number;
}

/** «مكسب كل أمر صيانة»: what was billed less the parts and costs recorded on the order. */
function JobProfit() {
  const { money, currency } = useMoney();
  const [period, setPeriod] = useState<Period>('month');
  const range = period === 'month' ? `?from=${today().slice(0, 8)}01&to=${today()}` : '';
  const found = useLoad(
    () =>
      api<Jobs>(`/v1/maintenance/profit${range}`).then(
        (p) => ({ range, p }),
        (err: unknown) => {
          // A server without the report yet.
          if (err instanceof ApiError && err.status === 404) return { range, p: null };
          throw err;
        },
      ),
    range,
  );
  const report = found.data?.range === range ? found.data.p : undefined;
  if (report === null) return null;
  // Bar lengths only: these numbers are pixels, never amounts.
  const widest = Math.max(1, ...(report?.rows ?? []).map((r) => Number(r.revenue ?? '0')));
  return (
    <section className="t-panel" aria-labelledby="h-jobs">
      <div className="t-panel-b t-stack">
        <h2 id="h-jobs">{tr('ربح كل أمر صيانة')}</h2>
        <p className="t-muted">{tr('بعد قطع الغيار والأجور المسجلة على الأمر')}</p>
        <Segments<Period>
          label={tr('الفترة')}
          value={period}
          onChange={setPeriod}
          options={[
            ['month', tr('هذا الشهر')],
            ['all', tr('كل المدة')],
          ]}
        />
        <Messages error={found.error} />
        {report && report.rows.length ? (
          <p>
            <b className="t-num">{outcome(report.totals.profit, money)}</b>{' '}
            {currencyLabel(currency)}
          </p>
        ) : null}
        {report?.notBilled ? (
          <p className="t-hint">
            {tr('أوامر منتهية لم تُحاسَب: {n}، ولا تدخل في المجموع.', { n: report.notBilled })}
          </p>
        ) : null}
      </div>
      {!report ? (
        found.error ? null : (
          <Loading />
        )
      ) : report.rows.length === 0 ? (
        <Empty title={tr('لا توجد أوامر منتهية في هذه الفترة')} icon="info" />
      ) : (
        <ul className="t-cards">
          {report.rows.map((r) => (
            <li key={r.id}>
              <span className="t-row">
                <Link href={`/maintenance/orders/${r.id}`}>
                  {r.device}: {r.title}
                </Link>
                <b className="t-num">
                  {r.profit === null ? tr('لم يُحاسَب') : outcome(r.profit, money)}
                </b>
              </span>
              <small className="t-muted">
                {r.revenue === null
                  ? tr('صُرف {cost}', { cost: money(r.cost) })
                  : tr('دخل {revenue}، وصُرف {cost}', {
                      revenue: money(r.revenue),
                      cost: money(r.cost),
                    })}
              </small>
              <div
                className={`t-profit-bar${r.profit !== null && compare(r.profit, '0') < 0 ? ' is-loss' : ''}`}
                aria-hidden="true"
              >
                <i
                  style={{ width: `${Math.max(0, (Number(r.revenue ?? '0') / widest) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** «تكلفة القطعة»: what each recipe costs today, before anything is sold. */
function UnitCosts() {
  const { money, currency } = useMoney();
  const found = useLoad(() => api<RecipeRow[]>('/v1/manufacturing/recipes'), 'recipes');
  const rows = (found.data ?? []).filter((r) => r.isActive && r.unitCost !== null).slice(0, 10);
  if (!rows.length) return null;
  return (
    <section className="t-panel" aria-labelledby="h-unit">
      <div className="t-panel-h">
        <h2 id="h-unit">{tr('تكلفة القطعة')}</h2>
      </div>
      <ul className="t-rows">
        {rows.map((r) => (
          <li key={r.id}>
            <span className="t-grow">
              <b>{r.item.nameAr}</b>
              <small>
                {r.item.salePrice !== null
                  ? tr('سعر البيع قبل الضريبة {price}', { price: money(r.item.salePrice) })
                  : tr('لم يُحدَّد سعر بيع')}
              </small>
            </span>
            <b className="t-num">
              {money(r.unitCost!)} {currencyLabel(currency)}
            </b>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Debtors() {
  const { access } = useSession();
  const { money } = useMoney();
  const found = useLoad(
    () => api<{ rows: Owing[] }>(`/v1/accounting/reports/aging?party=customer&asOf=${today()}`),
    'debtors',
  );
  const owing = (found.data?.rows ?? [])
    .filter((r) => compare(r.balance, '0') > 0)
    .sort((a, b) => compare(b.balance, a.balance))
    .slice(0, 8);
  if (!owing.length || !can(access, 'accounting.reports.view')) return null;
  return (
    <section className="t-panel" aria-labelledby="h-owing">
      <div className="t-panel-h">
        <h2 id="h-owing">{tr('مستحق على العملاء')}</h2>
      </div>
      <ul className="t-rows">
        {owing.map((r) => (
          <li key={r.partyId}>
            <span className="t-grow">{r.name}</span>
            <span className="t-num">{money(r.balance)}</span>
          </li>
        ))}
      </ul>
      <div className="t-panel-b">
        <Link href="/accounting/reports?tab=aging&party=customer">{tr('كل العملاء')}</Link>
      </div>
    </section>
  );
}

/** «الماليات»: the cash now, the three everyday vouchers, and what earns. */
export default function MoneyPage() {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const reports = can(access, 'accounting.reports.view') && access.modules.includes('accounting');
  const summary = useLoad(
    () =>
      reports
        ? api<Summary>(`/v1/accounting/reports/summary?date=${today()}`)
        : Promise.resolve(null),
    String(reports),
  );
  if (!journeyOf(access.company.sector)) {
    return (
      <p>
        <Link href="/">{tr('اليوم')}</Link>
      </p>
    );
  }
  const actions = [
    access.modules.includes('sales') && can(access, 'sales.receipts.create')
      ? { href: '/sales/receipts/new', label: tr('قبض') }
      : null,
    // A kitchen buys every day and has no purchases tab of its own.
    journeyOf(access.company.sector)?.kind === 'restaurant' &&
    access.modules.includes('purchases') &&
    can(access, 'purchases.invoices.create')
      ? { href: '/purchases/invoices?new=1', label: tr('شراء مواد خام') }
      : null,
    access.modules.includes('purchases') && can(access, 'purchases.payments.create')
      ? { href: '/purchases/payments?new=1', label: tr('دفع لمورد') }
      : null,
    access.modules.includes('accounting') && can(access, 'accounting.journal.post')
      ? { href: '/accounting/expenses', label: tr('مصروف') }
      : null,
  ].filter((a) => a !== null);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الماليات')}</h1>
      </div>
      <Messages error={summary.error} />
      {summary.data?.cash ? (
        <section className="t-journey-hero">
          <p>{tr('الرصيد النقدي اليوم')}</p>
          <strong>
            <BalanceFigure value={summary.data.cash} /> {currencyLabel(currency)}
          </strong>
          {summary.data.retentionHeld && compare(summary.data.retentionHeld, '0') > 0 ? (
            <p>
              {tr('ولك أيضًا {held} محتجزة لدى العملاء حتى تسليم الأعمال', {
                held: money(summary.data.retentionHeld),
              })}
            </p>
          ) : null}
        </section>
      ) : null}
      {summary.data?.cash && compare(summary.data.cash, '0') < 0 ? (
        <OpeningMoney onDone={summary.reload} />
      ) : null}
      {actions.length ? (
        <div className="t-money-actions">
          {actions.map((a) => (
            <Link key={a.href} className="t-btn t-btn-secondary" href={a.href}>
              {a.label}
            </Link>
          ))}
        </div>
      ) : null}
      {journeyOf(access.company.sector)?.kind === 'factory' ? (
        <>
          {reports ? <ItemProfit factory /> : null}
          {access.modules.includes('manufacturing') &&
          canCompany(access, 'manufacturing.recipes.view') &&
          canCompany(access, 'manufacturing.costs.view') ? (
            <UnitCosts />
          ) : null}
        </>
      ) : journeyOf(access.company.sector)?.kind === 'restaurant' ? (
        <>{reports ? <DishProfit /> : null}</>
      ) : journeyOf(access.company.sector)?.kind === 'service' ? (
        access.modules.includes('maintenance') &&
        access.modules.includes('sales') &&
        canCompany(access, 'maintenance.costs.view') &&
        (canCompany(access, 'maintenance.orders.view') ||
          canCompany(access, 'maintenance.orders.manage')) &&
        canCompany(access, 'sales.invoices.view') ? (
          <JobProfit />
        ) : null
      ) : journeyOf(access.company.sector)?.kind === 'retail' ? (
        reports ? (
          <ItemProfit />
        ) : null
      ) : journeyOf(access.company.sector)?.kind === 'property' ? (
        access.modules.includes('real_estate') &&
        (can(access, 'realestate.leases.view') || can(access, 'realestate.sales.view')) ? (
          <IncomePanel />
        ) : null
      ) : journeyOf(access.company.sector)?.kind === 'online' ? (
        reports ? (
          <ItemProfit online />
        ) : null
      ) : access.modules.includes('projects') && can(access, 'projects.finance.view') ? (
        <ProjectProfit />
      ) : null}
      {reports ? <Debtors /> : null}
    </>
  );
}
