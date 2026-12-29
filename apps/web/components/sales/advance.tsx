'use client';

import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { printed } from '../e-invoicing/data';
import { EInvoicePanel } from '../e-invoicing/panel';
import { A4Document } from '../print/a4-document';
import { Alert, Dialog, Loading, SelectField } from '../ui';
import { Messages, useAction, useLoad, useMoney } from './common';
import { findCustomer, receiptOptions, type AdvanceInvoice, type AdvanceTaxCode } from './data';

/** The tax already inside an amount received. The server works it out the same way. */
export const taxInside = (amount: string, rate: string, currency: string) =>
  roundToCurrency(div(mul(amount, rate), add('100', rate), 10), currency);

export function TaxChoices({ codes }: { codes: AdvanceTaxCode[] }) {
  return codes.map((c) => (
    <option key={c.id} value={c.id}>
      {tr('خاضع للضريبة {rate}%', { rate: c.rate })}
      {codes.length > 1 ? ` (${c.nameAr})` : ''}
    </option>
  ));
}

/** Invoices all of a receipt's money that is not taxed yet. */
export function IssueAdvanceDialog({
  receiptId,
  amount,
  onClose,
  onDone,
}: {
  receiptId: string;
  amount: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { currency, money } = useMoney();
  const options = useLoad(receiptOptions, receiptId);
  const [picked, setPicked] = useState('');
  const { busy, error, run } = useAction();
  const codes = options.data?.advanceTaxCodes ?? [];
  const code = codes.find((c) => c.id === picked);
  const tax = code ? taxInside(amount, code.rate, currency) : null;

  async function issue() {
    const ok = await run(async () => {
      await api(`/v1/sales/receipts/${receiptId}/advance-invoices`, {
        method: 'POST',
        body: { taxCodeId: picked },
      });
    });
    if (ok) onDone();
  }

  return (
    <Dialog
      title={tr('فاتورة دفعة مقدمة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !code}
            onClick={() => void issue()}
          >
            {tr('إصدار الفاتورة')}
          </button>
        </>
      }
    >
      <Messages error={error ?? options.error} />
      <p style={{ margin: 0 }}>
        {tr('مبلغ الفاتورة (شامل الضريبة):')}{' '}
        <b className="t-num">
          {money(amount)} {currency}
        </b>
      </p>
      <SelectField label={tr('الضريبة')} value={picked} onChange={(e) => setPicked(e.target.value)}>
        <option value="">{tr('اختر الضريبة')}</option>
        <TaxChoices codes={codes} />
      </SelectField>
      {tax ? (
        <p style={{ margin: 0 }} role="status">
          {tr('قبل الضريبة {net} · الضريبة {tax}', {
            net: money(sub(amount, tax)),
            tax: money(tax),
          })}
        </p>
      ) : null}
    </Dialog>
  );
}

const WHY = {
  allocation: 'استُخدم المبلغ في فاتورة',
  refund: 'رُدّ المبلغ للعميل',
  reversal: 'أُلغي سند القبض',
};

/** The receipt's advance invoices, and what of each was given back. */
export function AdvancePanels({
  receiptId,
  receiptNumber,
  customerId,
  advances,
  numbers,
  onPrinting,
  onChanged,
}: {
  receiptId: string;
  receiptNumber: string;
  customerId: string;
  advances: AdvanceInvoice[];
  /** Numbers of the invoices the receipt was allocated to. */
  numbers: Map<string, string | null>;
  onPrinting: (printing: boolean) => void;
  onChanged: () => void;
}) {
  const { money } = useMoney();
  const [printing, setPrinting] = useState<AdvanceInvoice | null>(null);
  const print = (a: AdvanceInvoice | null) => {
    setPrinting(a);
    onPrinting(Boolean(a));
  };
  return (
    <>
      {advances.map((a) => (
        <div key={a.id}>
          <section className="t-panel" aria-label={a.number}>
            <div className="t-panel-h t-row">
              <b>
                {tr('فاتورة دفعة مقدمة')} <bdi dir="ltr">{a.number}</bdi>
              </b>
              <span className="t-muted">{formatDate(a.date)}</span>
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm t-push"
                onClick={() => print(a)}
              >
                {tr('طباعة الفاتورة')}
              </button>
            </div>
            <div className="t-panel-b">
              <div>
                {tr('قبل الضريبة:')} <span className="t-num">{money(a.net)}</span>
              </div>
              <div>
                {tr('الضريبة ({rate}%):', { rate: a.rate })}{' '}
                <span className="t-num">{money(a.tax)}</span>
              </div>
              <div>
                {tr('الإجمالي:')} <b className="t-num">{money(a.gross)}</b>
              </div>
              {compare(a.releasedGross, '0') > 0 ? (
                <div>
                  {tr('المخصوم منها:')} <span className="t-num">{money(a.releasedGross)}</span>{' '}
                  {tr('(ضريبتها {tax}) · الباقي {left}', {
                    tax: money(a.releasedTax),
                    left: money(sub(a.gross, a.releasedGross)),
                  })}
                </div>
              ) : null}
            </div>
            {a.releases.length ? (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('رقم الخصم')}</th>
                      <th>{tr('التاريخ')}</th>
                      <th>{tr('السبب')}</th>
                      <th className="n">{tr('المبلغ')}</th>
                      <th className="n">{tr('الضريبة')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.releases.map((r) => (
                      <tr key={r.id}>
                        <td className="t-num">{r.number}</td>
                        <td className="t-num">{formatDate(r.date)}</td>
                        <td>
                          {tr(WHY[r.reason])}
                          {r.invoiceId ? (
                            <Link className="t-sub" href={`/sales/invoices/${r.invoiceId}`}>
                              {numbers.get(r.invoiceId) ?? tr('عرض الفاتورة')}
                            </Link>
                          ) : null}
                        </td>
                        <td className="n t-num">{money(r.gross)}</td>
                        <td className="n t-num">{money(r.tax)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
          <EInvoicePanel eInvoice={a.eInvoice} onChanged={onChanged} />
        </div>
      ))}
      {printing ? (
        <PrintDialog
          receiptId={receiptId}
          receiptNumber={receiptNumber}
          customerId={customerId}
          advance={printing}
          onClose={() => print(null)}
        />
      ) : null}
    </>
  );
}

/** The paper is mounted while this is open, so its logo and code are ready when printed. */
function PrintDialog({
  receiptId,
  receiptNumber,
  customerId,
  advance,
  onClose,
}: {
  receiptId: string;
  receiptNumber: string;
  customerId: string;
  advance: AdvanceInvoice;
  onClose: () => void;
}) {
  const { money, currency } = useMoney();
  const buyer = useLoad(
    async () => ({ customer: await findCustomer(customerId) }),
    `${receiptId}:${customerId}`,
  );
  const e = advance.eInvoice;
  const customer = buyer.data?.customer ?? null;
  // As on a sales invoice: the e-invoice says which kind it is; without one, the VAT number.
  const simplified =
    e && !e.authority && e.simplified !== null ? e.simplified : !customer?.vatNumber;
  const title = simplified
    ? 'فاتورة ضريبية مبسطة - دفعة مقدمة' // i18n-ignore: printed
    : 'فاتورة ضريبية - دفعة مقدمة'; // i18n-ignore: printed
  const { qr, warning } = printed(e, 'invoice', title);
  return (
    <Dialog
      title={tr('طباعة الفاتورة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!buyer.data}
            onClick={() => window.print()}
          >
            {tr('طباعة', undefined, 'action')}
          </button>
        </>
      }
    >
      <Messages error={buyer.error} />
      {buyer.data ? (
        <>
          <p style={{ margin: 0 }}>
            <bdi dir="ltr">{advance.number}</bdi> ·{' '}
            <span className="t-num">{money(advance.gross)}</span> {currency}
          </p>
          {warning ? <Alert tone="warn" title={tr(warning)} /> : null}
          <A4Document
            title={title}
            number={advance.number}
            warning={warning}
            qr={qr}
            dates={[['التاريخ', advance.date]] /* i18n-ignore: printed */}
            customer={customer}
            lines={[
              {
                key: 1,
                name: 'دفعة مقدمة', // i18n-ignore: printed
                qty: '1',
                unitPrice: advance.net,
                discount: null,
                net: advance.net,
                tax: advance.tax,
                taxRate: advance.rate,
              },
            ]}
            totals={{ netTotal: advance.net, taxTotal: advance.tax, total: advance.gross }}
            notes={[`دفعة مقدمة على سند القبض ${receiptNumber}`] /* i18n-ignore: printed */}
          />
        </>
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}
