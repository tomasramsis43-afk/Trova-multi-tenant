'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useState } from 'react';
import { ContractDialog } from '../../../../../components/maintenance/contract-dialog';
import { ContractPaper } from '../../../../../components/maintenance/contract-paper';
import {
  CONTRACT_STATE,
  Fact,
  FailureAlert,
  MNT,
  ORDER_STATUS,
  useMntAccess,
  useMntSave,
  type Contract,
  type ContractOptions,
} from '../../../../../components/maintenance/data';
import {
  DialogButtons,
  money,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { today } from '../../../../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../../../../lib/messages/maintenance';
import { can } from '../../../../../lib/nav';

export default function MaintenanceContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { may, access } = useMntAccess();
  const writable = access.subscription.writable;
  const manage = may('orders.manage') && writable;
  const bill =
    manage &&
    access.modules.includes('sales') &&
    can(access, 'sales.invoices.create') &&
    can(access, 'sales.invoices.post');
  const data = useLoad(
    async () => ({
      contract: await api<Contract>(`${MNT}/contracts/${id}`),
      options: manage ? await api<ContractOptions>(`${MNT}/contracts/options`) : null,
    }),
    id,
    MAINTENANCE_ERRORS,
  );
  const { busy, failure, save } = useMntSave();
  const [open, setOpen] = useState<'end' | 'renew' | null>(null);
  const [date, setDate] = useState(today());
  const [ahead, setAhead] = useState(false);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { contract: c, options } = data.data;
  const currency = access.company.baseCurrency;

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/maintenance/contracts">{tr('عقود الصيانة')}</Link>
          </p>
          <h1>{c.title}</h1>
          <p className="t-num t-muted">{c.number}</p>
        </div>
        <div className="t-row t-push mnt-side">
          <StatusBadge status={c.state} of={CONTRACT_STATE} />
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة العقد')}
          </button>
          {manage && options ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen('renew')}
            >
              {tr('تجديد العقد')}
            </button>
          ) : null}
          {manage && c.state === 'active' && !c.endedOn ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setOpen('end')}
            >
              {tr('إنهاء العقد')}
            </button>
          ) : null}
        </div>
      </div>
      <FailureAlert failure={failure} />
      {ahead ? (
        <Alert
          tone="info"
          title={tr('صدرت فواتير أقساط لفترات بعد الإنهاء. أصدر لها إشعارًا دائنًا.')}
        />
      ) : null}
      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          <Fact label={tr('العميل')}>{c.customer.nameAr}</Fact>
          <Fact label={tr('الفرع')}>{c.branch.name}</Fact>
          <Fact label={tr('بداية العقد')}>{formatDate(c.startDate)}</Fact>
          <Fact label={tr('نهاية العقد')}>{formatDate(c.endDate)}</Fact>
          {c.endedOn ? <Fact label={tr('أُنهي في')}>{formatDate(c.endedOn)}</Fact> : null}
          <Fact label={tr('الزيارات')}>{tr('زيارة كل {n} شهر', { n: c.visitMonths })}</Fact>
          <Fact label={tr('قطع الغيار')}>
            {c.includesParts ? tr('قطع الغيار مشمولة') : tr('قطع الغيار غير مشمولة')}
          </Fact>
          {c.technicians.length ? (
            <Fact label={tr('الفني')}>{c.technicians.join('، ')}</Fact>
          ) : null}
          <Fact label={tr('الأجهزة المشمولة')}>
            {c.equipment.map((e, i) => (
              <span key={e.id}>
                {i ? '، ' : ''}
                <Link href={`/maintenance/equipment/${e.id}`}>{e.name}</Link>
              </span>
            ))}
          </Fact>
          {c.notes ? <Fact label={tr('شروط العقد وملاحظاته')}>{c.notes}</Fact> : null}
        </dl>
      </section>

      <section className="t-panel" aria-label={tr('الأقساط')}>
        <div className="t-panel-h">
          <h2>{tr('الأقساط')}</h2>
        </div>
        <ul className="t-list">
          {c.installments.map((i) => (
            <li key={i.id} className="t-list-row mnt-row">
              <span className="mnt-main">
                <b>
                  {tr('قسط {n}', { n: i.seq })} ·{' '}
                  <span className="t-num">{money(i.amount, currency)}</span>
                </b>
                <span className="t-muted" style={{ display: 'block' }}>
                  {tr('موعد {date}', { date: formatDate(i.dueDate) })}
                  {Number(i.paid) > 0 ? ` · ${tr('المحصّل')} ${money(i.paid, currency)}` : ''}
                  {Number(i.credited) > 0
                    ? ` · ${tr('إشعار دائن')} ${money(i.credited, currency)}`
                    : ''}
                </span>
              </span>
              <span className="t-row mnt-side">
                {i.cancelled ? <span className="t-badge">{tr('ملغى')}</span> : null}
                {i.overdue ? <span className="t-badge is-bad">{tr('مستحق')}</span> : null}
                {!i.cancelled && Number(i.open) === 0 && Number(i.paid) > 0 ? (
                  <span className="t-badge is-ok">{tr('مسدد')}</span>
                ) : null}
                {i.invoiceId ? (
                  <Link href={`/sales/invoices/${i.invoiceId}`}>{tr('الفاتورة')}</Link>
                ) : bill && !i.cancelled ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void save(async () => {
                        await api(`${MNT}/contracts/${c.id}/installments/${i.id}/invoice`, {
                          method: 'POST',
                        });
                        data.reload();
                      })
                    }
                  >
                    {tr('إصدار الفاتورة')}
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        <p className="t-muted t-panel-b">{tr('يُحصّل القسط بسند قبض على فاتورته.')}</p>
      </section>

      <section className="t-panel" aria-label={tr('الزيارات')}>
        <div className="t-panel-h">
          <h2>{tr('الزيارات')}</h2>
        </div>
        {c.visits.length || c.planned.length ? (
          <ul className="t-list">
            {c.visits.map((v) => (
              <li key={v.id}>
                <Link href={`/maintenance/orders/${v.id}`} className="t-list-row mnt-row">
                  <span className="mnt-main">
                    <b>{v.equipment.name}</b>
                    <span className="t-muted" style={{ display: 'block' }}>
                      <span className="t-num">{v.number}</span> ·{' '}
                      {tr('موعد {date}', { date: formatDate(v.dueDate) })}
                    </span>
                  </span>
                  <StatusBadge status={v.status} of={ORDER_STATUS} />
                </Link>
              </li>
            ))}
            {c.planned.map((p) => (
              <li key={`${p.equipment.id}-${p.date}`} className="t-list-row mnt-row">
                <span className="mnt-main">
                  <b>{p.equipment.name}</b>
                  <span className="t-muted" style={{ display: 'block' }}>
                    {tr('موعد {date}', { date: formatDate(p.date) })}
                  </span>
                </span>
                <span className="t-badge">{tr('مجدولة')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title={tr('لا توجد زيارات')} icon="info" />
        )}
      </section>

      <ContractPaper contract={c} currency={currency} />

      {open === 'end' ? (
        <Dialog
          title={tr('إنهاء العقد')}
          onClose={() => setOpen(null)}
          footer={
            <DialogButtons
              onClose={() => setOpen(null)}
              disabled={busy || !date}
              label={tr('إنهاء العقد')}
              onSave={() =>
                void save(async () => {
                  const done = await api<{ ahead: number }>(`${MNT}/contracts/${c.id}/end`, {
                    method: 'POST',
                    body: { date },
                  });
                  setOpen(null);
                  setAhead(done.ahead > 0);
                  data.reload();
                })
              }
            />
          }
        >
          <FailureAlert failure={failure} />
          <Alert
            tone="info"
            title={tr(
              'تتوقف الزيارات بعد هذا التاريخ، وتُلغى الأقساط التي لم تبدأ فترتها ولم تصدر فاتورتها.',
            )}
          />
          <Field
            label={tr('تاريخ الإنهاء')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Dialog>
      ) : null}
      {open === 'renew' && options ? (
        <ContractDialog
          options={options}
          renewing={c}
          onClose={() => setOpen(null)}
          onSaved={(made) => {
            setOpen(null);
            router.push(`/maintenance/contracts/${made}`);
          }}
        />
      ) : null}
    </>
  );
}
