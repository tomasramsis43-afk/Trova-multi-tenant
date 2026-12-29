'use client';

import { add, compare, isZero, sub } from '@trova/money';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AdvancePanels, IssueAdvanceDialog } from '../../../../../components/sales/advance';
import {
  AllocationTable,
  checkAllocations,
  spread,
  type Allocated,
} from '../../../../../components/sales/allocations';
import { ReceiptPaper } from '../../../../../components/sales/receipt-paper';
import { money as foreignMoney } from '../../../../../components/purchases/common';
import { Messages, useAction, useLoad, useMoney } from '../../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  useSearchList,
  type Customer,
  type Invoice,
  type OpenInvoice,
  type Receipt,
} from '../../../../../components/sales/data';
import { Alert, Dialog, Field, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { isEn, tr } from '../../../../../lib/i18n';

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const state = useLoad(async () => {
    const receipt = await api<Receipt>(`/v1/sales/receipts/${id}`);
    const numbers = await Promise.all(
      receipt.allocations
        .flatMap((a) => (a.invoiceId ? [a.invoiceId] : []))
        .map((invoiceId) =>
          api<Invoice>(`/v1/sales/invoices/${invoiceId}`).then(
            (i) => [invoiceId, i.number] as const,
            () => [invoiceId, null] as const,
          ),
        ),
    );
    return { receipt, numbers: new Map(numbers) };
  }, id);
  const [open, setOpen] = useState<OpenInvoice[] | null>(null);
  const [values, setValues] = useState<Allocated>({});
  const [reversing, setReversing] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [printingAdvance, setPrintingAdvance] = useState(false);
  const [revDate, setRevDate] = useState(today());
  const [reason, setReason] = useState('');
  const { busy, error, notice, run } = useAction();

  if (!state.data) return state.error ? <Alert tone="bad" title={state.error} /> : <Loading />;
  const { receipt, numbers } = state.data;
  const { account } = receipt;
  // A foreign receipt is fully allocated; cash less the debt it settled is the FX difference.
  const left = receipt.currency
    ? '0'
    : sub(
        add(receipt.amount, receipt.withheld ?? '0'),
        add('0', ...receipt.allocations.map((a) => a.amount)),
      );
  const live = !receipt.reversal;
  const check = checkAllocations(open ?? [], values, currency, left);

  async function startAllocating() {
    await run(async () => {
      const list = await api<OpenInvoice[]>(
        `/v1/sales/receipts/open-invoices?customerId=${receipt.customerId}`,
      );
      setValues({});
      // An advance is company currency: it cannot be set against a foreign invoice.
      setOpen(
        list.filter((i) => !i.currency && !receipt.allocations.some((a) => a.invoiceId === i.id)),
      );
    });
  }

  async function allocate() {
    await run(async () => {
      await api(`/v1/sales/receipts/${id}/allocations`, {
        method: 'POST',
        body: { allocations: check.allocations },
      });
      return tr('وُزّع المبلغ على الفواتير.');
    });
    setOpen(null);
    state.reload();
  }

  async function reverse() {
    await run(async () => {
      await api(`/v1/sales/receipts/${id}/reverse`, {
        method: 'POST',
        body: { date: revDate, reason: reason.trim() },
      });
      return tr('عُكس السند وأُعيد فتح فواتيره.');
    });
    setReversing(false);
    state.reload();
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr('سند قبض')} {receipt.number}
          </h1>
          <p className="t-muted">
            {access.company.legalName} · {formatDate(receipt.date)}
          </p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${live ? 'is-ok' : 'is-bad'}`}>
            {live ? tr('مرحّل') : tr('معكوس')}
          </span>
          {live && compare(left, '0') > 0 && can(access, 'sales.receipts.create') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => void startAllocating()}
            >
              {tr('توزيع على فواتير')}
            </button>
          ) : null}
          {live &&
          compare(receipt.untaxedAdvance ?? '0', '0') > 0 &&
          can(access, 'sales.receipts.create') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() => setIssuing(true)}
            >
              {tr('فاتورة دفعة مقدمة')}
            </button>
          ) : null}
          {live && can(access, 'sales.receipts.reverse') ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => setReversing(true)}
            >
              {tr('عكس السند')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <Messages error={error ?? state.error} notice={notice} />
      {receipt.reversal ? (
        <Alert
          tone="bad"
          title={tr('عُكس بتاريخ {date}', { date: formatDate(receipt.reversal.date) })}
        >
          {receipt.reversal.reason}
        </Alert>
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b">
          <div>
            {tr('استلمنا من:')} <b>{customerLabel(customers.byId.get(receipt.customerId))}</b>
          </div>
          <div>
            {tr('المبلغ:')}{' '}
            <b className="t-num">
              {money(receipt.amount)} {currency}
            </b>
          </div>
          {Number(receipt.withheld) ? (
            <div>
              {tr('ضريبة مستقطعة:')}{' '}
              <b className="t-num">
                {money(receipt.withheld!)} {currency}
              </b>
            </div>
          ) : null}
          {receipt.currency ? (
            <div>
              {tr('دفع العميل')}{' '}
              <b className="t-num">
                {foreignMoney(receipt.fxAmount!, receipt.currency)} {receipt.currency}
              </b>
              {tr(
                '. مبالغ الفواتير بعملة الشركة بسعر كل فاتورة، وفرقها عن المبلغ المقبوض فرق صرف.',
              )}
            </div>
          ) : null}
          {account ? (
            <div>
              {tr('في حساب:')} {account.code} {account.nameAr}
            </div>
          ) : null}
          {receipt.reference ? (
            <div>
              {tr('المرجع:')} {receipt.reference}
            </div>
          ) : null}
          {receipt.memo ? <div className="t-muted">{receipt.memo}</div> : null}
          {live && !isZero(left) ? (
            <div>
              {tr('غير الموزع:')} <span className="t-num">{money(left)}</span>
            </div>
          ) : null}
        </div>
        {receipt.allocations.length ? (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الفاتورة')}</th>
                  <th className="n">{tr('المبلغ')}</th>
                </tr>
              </thead>
              <tbody>
                {receipt.allocations.map((a, n) => (
                  <tr key={a.invoiceId ?? n}>
                    <td>
                      {a.invoiceId ? (
                        <Link href={`/sales/invoices/${a.invoiceId}`}>
                          {numbers.get(a.invoiceId) ?? tr('عرض الفاتورة')}
                        </Link>
                      ) : (
                        tr('فاتورة في فرع آخر')
                      )}
                    </td>
                    <td className="n t-num">
                      {money(a.amount)}
                      {receipt.currency ? (
                        <span className="t-sub">
                          {foreignMoney(a.fxAmount!, receipt.currency)} {receipt.currency}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      <AdvancePanels
        receiptId={id}
        receiptNumber={receipt.number}
        customerId={receipt.customerId}
        advances={receipt.advances ?? []}
        numbers={numbers}
        onPrinting={setPrintingAdvance}
        onChanged={state.reload}
      />
      {issuing ? (
        <IssueAdvanceDialog
          receiptId={id}
          amount={receipt.untaxedAdvance!}
          onClose={() => setIssuing(false)}
          onDone={() => {
            setIssuing(false);
            state.reload();
          }}
        />
      ) : null}
      {open ? (
        <Dialog
          wide
          title={tr('توزيع على فواتير')}
          onClose={() => setOpen(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen(null)}>
                {tr('تراجع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                disabled={!open.length}
                onClick={() => setValues(spread(open, left))}
              >
                {tr('توزيع على الأقدم')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || !check.valid || check.allocations.length === 0}
                onClick={() => void allocate()}
              >
                {tr('تأكيد التوزيع')}
              </button>
            </>
          }
        >
          <p className="t-num">
            {tr('المتاح')} {money(left)} {tr('· الموزع')} {money(check.sum)}
          </p>
          {open.length ? (
            <AllocationTable open={open} values={values} onChange={setValues} />
          ) : (
            <Alert tone="info" title={tr('لا توجد فواتير مفتوحة أخرى لهذا العميل.')} />
          )}
        </Dialog>
      ) : null}
      {reversing ? (
        <Dialog
          title={tr('عكس سند القبض')}
          onClose={() => setReversing(false)}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setReversing(false)}
              >
                {tr('تراجع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy || !reason.trim() || !revDate || revDate < receipt.date}
                onClick={() => void reverse()}
              >
                {tr('تأكيد العكس')}
              </button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            {tr('سيُسجَّل قيد عكسي بمبلغ {amount} {currency} وتُفتح الفواتير من جديد.', {
              amount: money(receipt.amount),
              currency,
            })}
          </p>
          <Field
            label={tr('تاريخ العكس')}
            type="date"
            min={receipt.date}
            value={revDate}
            onChange={(e) => setRevDate(e.target.value)}
          />
          <Field
            label={tr('سبب العكس')}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Dialog>
      ) : null}
      {isEn() && !printingAdvance ? (
        <ReceiptPaper
          receipt={receipt}
          customer={customers.byId.get(receipt.customerId)}
          account={account}
          numbers={numbers}
          left={left}
        />
      ) : null}
    </>
  );
}
