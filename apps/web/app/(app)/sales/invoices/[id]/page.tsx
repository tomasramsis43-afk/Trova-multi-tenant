'use client';

import { InstallmentDialog } from '../../../../../components/sales/installment-dialog';
import { suits } from '../../../../../lib/sector-screens';
import { isZero } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  ConfirmDialog,
  Messages,
  StatusBadge,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import {
  CUSTOMERS,
  useSearchList,
  type Customer,
  type Invoice,
  type ListRow,
  type OpenInvoice,
} from '../../../../../components/sales/data';
import { CorrectDialog } from '../../../../../components/sales/correct-dialog';
import { DocSheet } from '../../../../../components/sales/doc-sheet';
import { InvoiceJourney } from '../../../../../components/sales/invoice-journey';
import { NextStep } from '../../../../../components/sales/invoice-next';
import { ReminderDialog } from '../../../../../components/sales/reminder-dialog';
import { foreignMoney, fxNote, fxNoteAr } from '../../../../../components/sales/fx';
import { ProjectLink } from '../../../../../components/projects/project-select';
import { printed } from '../../../../../components/e-invoicing/data';
import { EInvoicePanel } from '../../../../../components/e-invoicing/panel';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { currencyLabel } from '../../../../../lib/format';
import {
  daysLate,
  dueWords,
  journeySteps,
  shortDate,
  type Journey,
} from '../../../../../lib/invoices';
import { today as localToday } from '../../../../../lib/ledger';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { tr, trx } from '../../../../../lib/i18n';

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const doc = useLoad(async () => {
    const invoice = await api<Invoice>(`/v1/sales/invoices/${id}`);
    const posted = invoice.status === 'posted';
    // Extras: the invoice still shows without the rights to them, or on an older server.
    const [notes, journey] = await Promise.all([
      posted
        ? api<ListRow[]>(`/v1/sales/credit-notes?invoiceId=${id}`).catch(() => [] as ListRow[])
        : [],
      api<Journey>(`/v1/sales/invoices/${id}/journey`).catch(() => null),
    ]);
    let open = posted ? (journey?.open ?? null) : null;
    let fxOpen = posted ? (journey?.fxOpen ?? null) : null;
    if (posted && open === null) {
      const found = await api<OpenInvoice[]>(
        `/v1/sales/receipts/open-invoices?customerId=${invoice.customerId}`,
      ).then(
        (l) => l.find((i) => i.id === id) ?? null,
        () => undefined,
      );
      if (found !== undefined) {
        open = found?.open ?? '0';
        // Not in the list: nothing is left in either currency.
        fxOpen = invoice.currency ? (found ? (found.fxOpen ?? null) : '0') : null;
      }
    }
    return { invoice, notes, open, fxOpen, journey: journey && { ...journey, open, fxOpen } };
  }, id);
  const [asking, setAsking] = useState<
    'post' | 'delete' | 'remind' | 'correct' | 'instalments' | null
  >(null);
  const { busy, error, notice, run } = useAction();

  async function post() {
    await run(async () => {
      const r = await api<{ status: 'posted' | 'pending_approval'; number?: string }>(
        `/v1/sales/invoices/${id}/post`,
        { method: 'POST' },
      );
      return r.status === 'posted'
        ? tr('رُحّلت الفاتورة برقم {number}.', { number: r.number ?? '' })
        : tr('أُرسلت الفاتورة للموافقة. تُرحَّل بعد اعتمادها.');
    });
    setAsking(null);
    doc.reload();
  }

  async function remove() {
    const ok = await run(async () => {
      await api(`/v1/sales/invoices/${id}`, { method: 'DELETE' });
    });
    setAsking(null);
    if (ok) router.replace('/sales/invoices');
  }

  if (!doc.data) return doc.error ? <Alert tone="bad" title={doc.error} /> : <Loading />;
  const { invoice, notes, open, fxOpen, journey } = doc.data;
  const today = localToday();
  const isDebit = invoice.isDebitNote ?? Boolean(invoice.correctsInvoiceId);
  const paper = isDebit
    ? printed(invoice.eInvoice, 'debit-note', 'إشعار مدين') // i18n-ignore
    : printed(invoice.eInvoice, 'invoice', 'فاتورة مبيعات'); // i18n-ignore
  const foreign = invoice.currency ?? null;
  const note = fxNote(invoice, currency);
  // What is owed, in the currency it is owed in.
  const dueIn = foreign && fxOpen !== null ? foreign : null;
  const due = dueIn ? fxOpen : open;
  const shown = (v: string) => (dueIn ? foreignMoney(v, dueIn) : money(v));
  const dueTotal = dueIn ? invoice.fxTotal! : invoice.total;
  // The paper and the lines are in the currency the customer was billed in.
  const lines = foreign
    ? invoice.lines.map((l) => ({
        ...l,
        unitPrice: l.fxUnitPrice!,
        discount: l.fxDiscount!,
        net: l.fxNet!,
        tax: l.fxTax!,
      }))
    : invoice.lines;
  const totals = foreign
    ? { netTotal: invoice.fxNetTotal!, taxTotal: invoice.fxTaxTotal!, total: invoice.fxTotal! }
    : invoice;
  // Not on an older server, nor where the Egyptian document for it is not built.
  const canDebit =
    invoice.status === 'posted' &&
    !isDebit &&
    !foreign &&
    !(access.company.countryCode === 'EG' && access.eInvoicing === 'test') &&
    can(access, 'sales.invoices.create');
  const customer = journey?.customer.name ?? customers.byId.get(invoice.customerId)?.nameAr ?? '—';
  const unpaid = due !== null && !isZero(due);
  const late = unpaid && daysLate(invoice.dueDate, today) > 0;
  const remindable = unpaid && can(access, 'sales.customers.view');
  const steps = journey
    ? journeySteps(invoice, journey, today, {
        orders: can(access, 'sales.invoices.view'),
        receipts: can(access, 'sales.receipts.view'),
      })
    : null;

  return (
    <>
      <Messages error={error ?? doc.error} notice={notice} />
      <div className={`t-inv${steps ? ' has-journey' : ''}`}>
        <header className="t-inv-head">
          <Link href="/sales/invoices" className="t-inv-back">
            {tr('كل الفواتير')}
          </Link>
          <div className="t-inv-title">
            <div>
              <h1>{customer}</h1>
              <p>
                {invoice.number ? (
                  <>
                    {trx('{title} {number}، صادرة {date}', {
                      title: tr(paper.title),
                      number: <bdi dir="ltr">{invoice.number}</bdi>,
                      date: shortDate(invoice.date, today),
                    })}
                  </>
                ) : (
                  <>
                    {tr('{title}، بتاريخ {date}', {
                      title: isDebit ? tr('مسودة إشعار مدين') : tr('مسودة فاتورة'),
                      date: shortDate(invoice.date, today),
                    })}
                  </>
                )}
              </p>
              <StatusBadge status={invoice.status} />
            </div>
            <div className="t-inv-sum">
              <strong>
                <span className="t-num">
                  {foreign ? foreignMoney(invoice.fxTotal!, foreign) : money(invoice.total)}
                </span>{' '}
                <small>{currencyLabel(foreign ?? currency)}</small>
              </strong>
              {foreign ? (
                <span className="t-muted">
                  {tr('يعادل')} {money(invoice.total)} {currencyLabel(currency)}
                </span>
              ) : null}
              {due !== null && due !== dueTotal ? (
                <span className="t-muted">
                  {isZero(due)
                    ? tr(invoice.replacedBy ? 'أُلغيت الفاتورة' : 'مسددة بالكامل')
                    : tr('المتبقي {amount} {value}', {
                        amount: shown(due),
                        value: currencyLabel(dueIn ?? currency),
                      })}
                </span>
              ) : null}
              {late ? <b className="t-inv-late">{dueWords(invoice.dueDate, today)}</b> : null}
            </div>
          </div>
          {invoice.correctsInvoiceId ? (
            <p className="t-muted">
              {tr('على الفاتورة')}{' '}
              <Link href={`/sales/invoices/${invoice.correctsInvoiceId}`}>
                {invoice.correctsNumber}
              </Link>
            </p>
          ) : null}
          {invoice.replaces ? (
            <p className="t-muted">
              {tr('بديلة عن فاتورة')}{' '}
              <Link href={`/sales/invoices/${invoice.replaces.id}`}>{invoice.replaces.number}</Link>
            </p>
          ) : null}
          {invoice.replacedBy ? (
            <p className="t-muted">
              {tr('حلّت محلها فاتورة')}{' '}
              <Link href={`/sales/invoices/${invoice.replacedBy.id}`}>
                {invoice.replacedBy.number ?? tr('مسودة')}
              </Link>
            </p>
          ) : null}
          {invoice.salesperson ? (
            <p className="t-muted">{tr('المندوب: {name}', { name: invoice.salesperson.name })}</p>
          ) : null}
          <ProjectLink project={invoice.project} />
        </header>
        {note ? <Alert tone="info" title={note} /> : null}
        {steps ? <InvoiceJourney steps={steps} /> : null}
        <div className="t-inv-paper">
          <DocSheet
            named={false}
            customerId={invoice.customerId}
            lines={lines}
            totals={totals}
            currency={foreign ?? undefined}
            memo={
              isDebit
                ? [
                    invoice.correctsNumber
                      ? tr('إشعار مدين على الفاتورة {number}: {reason}', {
                          number: invoice.correctsNumber,
                          reason: invoice.correctionReason ?? '',
                        })
                      : tr('إشعار مدين: {reason}', { reason: invoice.correctionReason ?? '' }),
                    invoice.memo,
                  ]
                    .filter(Boolean)
                    .join('. ')
                : [note, invoice.memo].filter(Boolean).join(' ') || null
            }
            printMemo={
              isDebit
                ? [
                    invoice.correctsNumber
                      ? `إشعار مدين على الفاتورة ${invoice.correctsNumber}: ${invoice.correctionReason}` // i18n-ignore
                      : `إشعار مدين: ${invoice.correctionReason}`, // i18n-ignore
                    invoice.memo,
                  ]
                    .filter(Boolean)
                    .join('. ')
                : // The rate and the base equivalent are on the paper too.
                  [fxNoteAr(invoice, currency), invoice.memo].filter(Boolean).join(' ') || null
            }
            dates={[
              ['التاريخ', invoice.date], // i18n-ignore
              ['الاستحقاق', invoice.dueDate], // i18n-ignore
            ]}
            print={{
              ...paper,
              number: invoice.number ?? null,
              warning: invoice.status === 'posted' ? paper.warning : 'مستند غير مرحّل — ليس فاتورة', // i18n-ignore
            }}
          />
        </div>
        <aside className="t-inv-side" aria-label={tr('الخطوة التالية')}>
          <NextStep
            invoice={invoice}
            open={open}
            fxOpen={fxOpen}
            today={today}
            busy={busy}
            onPost={() => setAsking('post')}
            onDelete={() => setAsking('delete')}
            onRemind={remindable ? () => setAsking('remind') : undefined}
          />
          <div className="t-inv-tools">
            <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
              {tr('طباعة', undefined, 'action')}
            </button>
            {invoice.status === 'draft' &&
            !isDebit &&
            !foreign &&
            suits('installment-sales', access) &&
            can(access, 'sales.invoices.create') &&
            can(access, 'sales.invoices.post') ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('instalments')}
              >
                {tr('بيع بالتقسيط')}
              </button>
            ) : null}
            {invoice.status === 'posted' && can(access, 'sales.invoices.create') ? (
              <Link
                className="t-btn t-btn-secondary"
                href={`/sales/credit-notes/new?invoice=${id}`}
              >
                {tr('إشعار دائن')}
              </Link>
            ) : null}
            {invoice.correctable ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('correct')}
              >
                {tr('تصحيح الفاتورة')}
              </button>
            ) : null}
            {/* The recurring screen is under accounting, in the company's currency only. */}
            {!isDebit &&
            !foreign &&
            access.modules.includes('accounting') &&
            can(access, 'sales.invoices.create') ? (
              <Link
                className="t-btn t-btn-ghost"
                href={`/accounting/recurring?kind=sales_invoice&from=${id}`}
              >
                {tr('اجعله متكررًا')}
              </Link>
            ) : null}
            {canDebit ? (
              <Link className="t-btn t-btn-secondary" href={`/sales/invoices/new?debit=${id}`}>
                {tr('إشعار مدين')}
              </Link>
            ) : null}
          </div>
        </aside>
        <div className="t-inv-more">
          <EInvoicePanel eInvoice={invoice.eInvoice} onChanged={doc.reload} />
          {invoice.debitNotes?.length ? (
            <section className="t-panel">
              <div className="t-panel-h">{tr('إشعارات مدينة على الفاتورة')}</div>
              <div className="t-panel-b t-row">
                {invoice.debitNotes.map((n) => (
                  <Link key={n.id} href={`/sales/invoices/${n.id}`} className="t-num">
                    {n.number ??
                      (n.status === 'rejected'
                        ? tr('مرفوض')
                        : n.status === 'pending_approval'
                          ? tr('بانتظار الموافقة')
                          : tr('مسودة'))}{' '}
                    ({money(n.total)})
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
          {notes.length ? (
            <section className="t-panel">
              <div className="t-panel-h">{tr('إشعارات دائنة على الفاتورة')}</div>
              <div className="t-panel-b t-row">
                {notes.map((n) => (
                  <Link key={n.id} href={`/sales/credit-notes/${n.id}`} className="t-num">
                    {n.number ?? tr('مسودة')} (
                    {n.currency
                      ? `${foreignMoney(n.fxTotal!, n.currency)} ${n.currency}`
                      : money(n.total)}
                    )
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>
      {asking === 'post' ? (
        <ConfirmDialog
          title={tr('ترحيل الفاتورة')}
          confirm={tr('تأكيد الترحيل')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void post()}
        >
          {tr(
            'سيُصرف المخزون ويُسجَّل القيد بمبلغ {amount} {currency}. لا يمكن تعديل الفاتورة بعد الترحيل.',
            { amount: money(invoice.total), currency },
          )}
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف المسودة')}
          confirm={tr('حذف نهائيًا')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void remove()}
        >
          {tr('ستُحذف هذه المسودة ولا يمكن استرجاعها.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'instalments' ? (
        <InstallmentDialog
          invoiceId={id}
          total={invoice.total}
          date={invoice.date}
          onClose={() => setAsking(null)}
          onDone={(planId) => router.push(`/sales/installments/${planId}`)}
        />
      ) : null}
      {asking === 'correct' ? (
        <CorrectDialog invoice={invoice} onClose={() => setAsking(null)} />
      ) : null}
      {asking === 'remind' && due !== null ? (
        <ReminderDialog
          reminder={{
            invoiceId: invoice.id,
            customer,
            number: invoice.number ?? '',
            open: due!,
            currency: dueIn ?? undefined,
            dueDate: invoice.dueDate,
          }}
          journey={journey}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </>
  );
}
