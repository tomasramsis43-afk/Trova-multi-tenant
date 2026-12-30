'use client';

import Link from 'next/link';
import { use, useState } from 'react';
import { MoneyDialog } from '../../../../../components/real-estate/collect-dialog';
import {
  RE,
  type Installment,
  type Lease,
  type Options,
} from '../../../../../components/real-estate/data';
import { money, useSave } from '../../../../../components/real-estate/dialogs';
import { latin } from '../../../../../components/inventory/common';
import {
  LeaseEditDialog,
  RepriceDialog,
} from '../../../../../components/real-estate/lease-changes';
import { PortalDialog } from '../../../../../components/real-estate/portal-dialog';
import { LeaseDialog } from '../../../../../components/real-estate/lease-dialog';
import { DialogButtons, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Dialog, Field, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { today } from '../../../../../lib/ledger';
import { REAL_ESTATE_ERRORS } from '../../../../../lib/messages/real-estate';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

type Open =
  | { kind: 'collect'; row: Installment }
  | { kind: 'deposit'; move: 'receive' | 'refund' | 'deduct' }
  | { kind: 'end' }
  | { kind: 'cancel' }
  | { kind: 'renew' }
  | { kind: 'edit' }
  | { kind: 'reprice' }
  | { kind: 'portal' }
  | null;

const left = (r: Installment) => (Number(r.amount) - Number(r.paid)).toFixed(2);

interface Preview {
  dropped: number;
  ahead: number;
  relieved: string;
  creditedOnInvoices: string;
  returnedFromCollections: string;
  depositHeld: string;
}

/** Ending early, with what it does to the money shown before it is done. */
function EndDialog({
  id,
  accounts,
  onClose,
  onSaved,
}: {
  id: string;
  accounts: Options['branches'][number]['accounts'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(today());
  const [prorate, setProrate] = useState(true);
  const [fee, setFee] = useState('');
  const [refundFrom, setRefundFrom] = useState(accounts[0]?.id ?? '');
  const { busy, error, save } = useSave(onSaved);
  const charge = latin(fee);
  const preview = useLoad(
    () => api<Preview>(`${RE}/leases/${id}/end-preview?date=${date}&prorate=${prorate}`),
    `${date}-${prorate}`,
    REAL_ESTATE_ERRORS,
  );
  const p = preview.data;
  const refunds = Number(p?.returnedFromCollections ?? 0) > 0;
  return (
    <Dialog
      title={tr('إنهاء العقد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${RE}/leases/${id}/end`, {
                method: 'POST',
                body: {
                  date,
                  prorate,
                  ...(Number(charge) > 0 ? { fee: charge } : {}),
                  ...(refunds ? { refundAccountId: refundFrom } : {}),
                },
              }),
            )
          }
          disabled={busy || !date || !money(charge) || !p || (refunds && !refundFrom)}
          label={tr('إنهاء العقد')}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('تاريخ الإنهاء')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <label className="t-check">
        <input type="checkbox" checked={prorate} onChange={(e) => setProrate(e.target.checked)} />
        {tr('محاسبة الفترة الحالية على الأيام المستخدمة فقط')}
      </label>
      <Field
        label={tr('غرامة الإنهاء المبكر شاملة الضريبة (اختياري)')}
        inputMode="decimal"
        value={fee}
        onChange={(e) => setFee(e.target.value)}
      />
      {preview.error ? <Alert tone="bad" title={preview.error} /> : null}
      {p ? (
        <ul className="t-rows">
          <li>
            {tr('يسقط عن المستأجر {amount}', { amount: formatAmount(p.relieved) })}
            {p.dropped ? ` · ${tr('أقساط ملغاة: {n}', { n: p.dropped })}` : ''}
          </li>
          {Number(p.creditedOnInvoices) > 0 ? (
            <li>
              {tr('يصدر إشعار دائن على الفواتير بمبلغ {amount}', {
                amount: formatAmount(p.creditedOnInvoices),
              })}{' '}
              {tr('وما دُفع منه زيادة يبقى رصيدًا للمستأجر يُرد من المبيعات.')}
            </li>
          ) : null}
          {Number(p.returnedFromCollections) > 0 ? (
            <li>
              {tr('يُرد للمستأجر من التحصيل {amount}', {
                amount: formatAmount(p.returnedFromCollections),
              })}
            </li>
          ) : null}
          {p.ahead ? (
            <li>{tr('أقساط مفوترة أو محصلة مقدمًا تبقى كما هي: {n}', { n: p.ahead })}</li>
          ) : null}
          {Number(p.depositHeld) > 0 ? (
            <li>
              {tr('مبلغ الضمان المحفوظ {amount}؛ ردّه أو اخصم منه من صفحة العقد.', {
                amount: formatAmount(p.depositHeld),
              })}
            </li>
          ) : null}
        </ul>
      ) : null}
      {refunds ? (
        <SelectField
          label={tr('يُصرف المبلغ المردود من')}
          value={refundFrom}
          onChange={(e) => setRefundFrom(e.target.value)}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
    </Dialog>
  );
}

export default function LeasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { access } = useSession();
  const writable = access.subscription.writable;
  const collect = writable && can(access, 'realestate.collect');
  const manage = writable && can(access, 'realestate.leases.manage');
  const [open, setOpen] = useState<Open>(null);
  const data = useLoad(
    async () => ({
      lease: await api<Lease>(`${RE}/leases/${id}`),
      options: collect || manage ? await api<Options>(`${RE}/options`) : null,
    }),
    id,
    REAL_ESTATE_ERRORS,
  );
  const act = useSave(() => data.reload());
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { lease: l, options } = data.data;
  const held = Number(l.depositHeld);

  return (
    <>
      <div className="t-ph">
        <h1>
          {l.property} - {l.unit}
        </h1>
        <div className="t-row t-push">
          <Link href="/realestate/leases" className="t-btn t-btn-ghost">
            {tr('العقود')}
          </Link>
          <Link href={`/realestate/leases/${l.id}/contract`} className="t-btn t-btn-ghost">
            {tr('طباعة العقد')}
          </Link>
          {manage && !l.renewal && l.status !== 'cancelled' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen({ kind: 'renew' })}
            >
              {tr('تجديد العقد')}
            </button>
          ) : null}
          {manage && l.status === 'active' ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setOpen({ kind: 'edit' })}
              >
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setOpen({ kind: 'reprice' })}
              >
                {tr('تغيير قيمة الإيجار')}
              </button>
            </>
          ) : null}
          {manage && l.status !== 'cancelled' ? (
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setOpen({ kind: 'portal' })}
            >
              {tr('صفحة المستأجر')}
            </button>
          ) : null}
          {manage && l.status === 'active' && l.startDate > today() ? (
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setOpen({ kind: 'cancel' })}
            >
              {tr('إلغاء العقد')}
            </button>
          ) : null}
          {manage && l.status === 'active' && l.startDate <= today() ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setOpen({ kind: 'end' })}
            >
              {tr('إنهاء العقد')}
            </button>
          ) : null}
        </div>
      </div>
      {act.error ? <Alert tone="bad" title={act.error} /> : null}
      <section className="t-panel t-panel-b">
        <p>
          <span dir="ltr">{l.number}</span> · {l.tenant}
          {l.phone ? (
            <>
              {' '}
              ·{' '}
              <a href={`tel:${l.phone}`} dir="ltr">
                {l.phone}
              </a>
            </>
          ) : null}
        </p>
        <p>
          <span className="t-num">{formatDate(l.startDate)}</span> {tr('إلى')}{' '}
          <span className="t-num">{formatDate(l.endDate)}</span>
          {l.status === 'cancelled' ? ` · ${tr('ملغي')}` : ''}
          {l.status === 'ended' && l.endedOn
            ? ` · ${tr('انتهى {date}', { date: formatDate(l.endedOn) })}`
            : ''}
          {l.externalNo ? ` · ${tr('رقم إيجار')} ${l.externalNo}` : ''}
        </p>
        {l.managed ? <p>{tr('يُحصَّل الإيجار لحساب مالك العقار.')}</p> : null}
        {l.renewedFrom ? (
          <p>
            {tr('تجديد للعقد')}{' '}
            <Link href={`/realestate/leases/${l.renewedFrom.id}`} dir="ltr">
              {l.renewedFrom.number}
            </Link>
          </p>
        ) : null}
        {l.renewal ? (
          <p>
            {tr('جُدِّد بالعقد')}{' '}
            <Link href={`/realestate/leases/${l.renewal.id}`} dir="ltr">
              {l.renewal.number}
            </Link>
          </p>
        ) : null}
        {Number(l.deposit) > 0 ? (
          <div className="t-row">
            <span>
              {tr('مبلغ الضمان المحفوظ {held} من {all}', {
                held: formatAmount(l.depositHeld),
                all: formatAmount(l.deposit),
              })}
            </span>
            {collect && options ? (
              <>
                {l.status === 'active' && !l.renewal && held < Number(l.deposit) ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    onClick={() => setOpen({ kind: 'deposit', move: 'receive' })}
                  >
                    {tr('استلام مبلغ الضمان')}
                  </button>
                ) : null}
                {held > 0 ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setOpen({ kind: 'deposit', move: 'refund' })}
                    >
                      {tr('رد مبلغ الضمان')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setOpen({ kind: 'deposit', move: 'deduct' })}
                    >
                      {tr('خصم تلفيات من مبلغ الضمان')}
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </section>
      <section className="t-panel">
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('القسط')}</th>
                <th>{tr('الاستحقاق')}</th>
                <th>{tr('المبلغ')}</th>
                <th>{tr('المحصّل')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {l.installments.map((r) => (
                <tr key={r.id}>
                  <td data-label={tr('القسط')} className="c-title t-num">
                    {r.note ?? r.seq}
                  </td>
                  <td data-label={tr('الاستحقاق')} className="t-num">
                    {formatDate(r.dueDate)}
                  </td>
                  <td data-label={tr('المبلغ')} className="t-num">
                    {formatAmount(r.amount)}
                  </td>
                  <td data-label={tr('المحصّل')} className="t-num">
                    {r.cancelled ? (
                      <span className="t-badge">{tr('ملغي')}</span>
                    ) : (
                      formatAmount(r.paid)
                    )}
                  </td>
                  <td>
                    {r.invoiceId ? (
                      <Link
                        href={`/sales/invoices/${r.invoiceId}`}
                        className="t-btn t-btn-ghost t-btn-sm"
                      >
                        {tr('الفاتورة')}
                      </Link>
                    ) : null}
                    {!r.cancelled && collect && Number(left(r)) > 0 ? (
                      <>
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          onClick={() => setOpen({ kind: 'collect', row: r })}
                        >
                          {tr('تحصيل')}
                        </button>
                        {!l.managed && !r.invoiceId ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={act.busy}
                            onClick={() =>
                              void act.save(() =>
                                api(`${RE}/installments/${r.id}/invoice`, { method: 'POST' }),
                              )
                            }
                          >
                            {tr('أصدر الفاتورة')}
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    {r.collections
                      .filter((c) => l.managed && !c.reversed)
                      .map((c) => (
                        <Link
                          key={`receipt-${c.id}`}
                          href={`/realestate/leases/${l.id}/receipts/${c.id}`}
                          className="t-btn t-btn-ghost t-btn-sm"
                        >
                          {Number(c.amount) < 0
                            ? tr('إيصال رد {amount}', { amount: formatAmount(c.amount.slice(1)) })
                            : tr('إيصال {amount}', { amount: formatAmount(c.amount) })}
                        </Link>
                      ))}
                    {collect
                      ? r.collections
                          .filter((c) => !c.reversed && Number(c.amount) > 0)
                          .map((c) => (
                            <button
                              type="button"
                              key={c.id}
                              className="t-btn t-btn-ghost t-btn-sm"
                              disabled={act.busy}
                              onClick={() =>
                                void act.save(() =>
                                  api(`${RE}/collections/${c.id}/reverse`, { method: 'POST' }),
                                )
                              }
                            >
                              {tr('إلغاء تحصيل {amount}', { amount: formatAmount(c.amount) })}
                            </button>
                          ))
                      : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {open?.kind === 'collect' && options ? (
        <MoneyDialog
          title={
            open.row.note
              ? tr('تحصيل: {title}', { title: open.row.note })
              : tr('تحصيل القسط {n}', { n: open.row.seq })
          }
          branchId={l.branchId}
          options={options}
          initial={left(open.row)}
          path={`installments/${open.row.id}/collect`}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open?.kind === 'deposit' && options ? (
        <MoneyDialog
          title={
            open.move === 'receive'
              ? tr('استلام مبلغ الضمان')
              : open.move === 'refund'
                ? tr('رد مبلغ الضمان')
                : tr('خصم تلفيات من مبلغ الضمان')
          }
          branchId={l.branchId}
          options={options}
          initial={open.move === 'receive' ? (Number(l.deposit) - held).toFixed(2) : l.depositHeld}
          path={`leases/${l.id}/deposit`}
          extra={{ kind: open.move }}
          withAccount={open.move !== 'deduct'}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open?.kind === 'renew' && options ? (
        <LeaseDialog
          renewOf={l}
          customers={[]}
          options={options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open?.kind === 'edit' && options ? (
        <LeaseEditDialog
          lease={l}
          options={options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open?.kind === 'reprice' ? (
        <RepriceDialog lease={l} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {open?.kind === 'portal' ? (
        <PortalDialog id={id} phone={l.phone} onClose={() => setOpen(null)} />
      ) : null}
      {open?.kind === 'cancel' ? (
        <Dialog
          title={tr('إلغاء العقد')}
          onClose={() => setOpen(null)}
          footer={
            <DialogButtons
              onClose={() => setOpen(null)}
              disabled={act.busy}
              label={tr('إلغاء العقد')}
              onSave={() =>
                void act.save(async () => {
                  await api(`${RE}/leases/${l.id}/cancel`, { method: 'POST' });
                  setOpen(null);
                })
              }
            />
          }
        >
          {act.error ? <Alert tone="bad" title={act.error} /> : null}
          <p>{tr('يُلغى العقد قبل بدايته، ويعود مبلغ الضمان المنقول إليه إلى العقد السابق.')}</p>
        </Dialog>
      ) : null}
      {open?.kind === 'end' ? (
        <EndDialog
          id={l.id}
          accounts={options?.branches.find((b) => b.id === l.branchId)?.accounts ?? []}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}
