'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { api } from '../../lib/api';
import { reminderText, whatsappLink, whatsappNumber, type Journey } from '../../lib/invoices';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import { Dialog, Loading } from '../ui';
import { tr } from '../../lib/i18n';

export interface Reminder {
  invoiceId: string;
  customer: string;
  number: string;
  open: string;
  /** Of `open`, when the invoice is in another currency than the company's. */
  currency?: string;
  dueDate: string;
}

/** A ready message to send by hand from WhatsApp. Trova sends nothing. */
export function ReminderDialog({
  reminder: r,
  journey,
  onClose,
}: {
  reminder: Reminder;
  /** Already loaded by the invoice page; the list asks for it here. */
  journey?: Journey | null;
  onClose: () => void;
}) {
  const { access } = useSession();
  const textId = useId();
  const [text, setText] = useState(() =>
    reminderText({
      customer: r.customer,
      number: r.number,
      amount: r.open,
      currency: r.currency ?? access.company.baseCurrency,
      dueDate: r.dueDate,
      today: today(),
      company: access.company.tradeName ?? access.company.legalName,
    }),
  );
  // undefined: still asking. null: could not ask.
  const [phone, setPhone] = useState<string | null | undefined>(
    journey ? journey.customer.phone : undefined,
  );
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  // Read before the text box takes the focus; given back on closing.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => opener?.focus(), [opener]);
  useEffect(() => {
    if (journey) return;
    let stop = false;
    api<Journey>(`/v1/sales/invoices/${r.invoiceId}/journey`).then(
      (j) => !stop && setPhone(j.customer.phone),
      () => {
        if (stop) return;
        setFailed(true);
        setPhone(null);
      },
    );
    return () => {
      stop = true;
    };
  }, [r.invoiceId, journey]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tr('نُسخت الرسالة.'));
    } catch {
      setCopied(tr('تعذّر النسخ. حدّد النص وانسخه يدويًا.'));
    }
  }

  const number = whatsappNumber(phone, access.company.countryCode);
  return (
    <Dialog
      title={tr('تذكير {customer}', { customer: r.customer })}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => void copy()}>
            {tr('انسخ الرسالة')}
          </button>
          {number ? (
            <a
              className="t-btn t-btn-primary"
              href={whatsappLink(number, text)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {tr('افتح واتساب')}
            </a>
          ) : null}
        </>
      }
    >
      <div className="t-field">
        <label className="t-label" htmlFor={textId}>
          {tr('نص الرسالة')}
        </label>
        <textarea
          id={textId}
          className="t-input t-remind-text"
          rows={6}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <p className="t-muted">
        {tr('لا يرسل Trova شيئًا بنفسه. يفتح واتساب والرسالة جاهزة، وأنت من يضغط إرسال.')}
      </p>
      {phone === undefined ? <Loading label={tr('جارٍ البحث عن رقم العميل')} /> : null}
      {phone !== undefined && !number ? (
        <p role="status">
          {failed
            ? tr('تعذّر جلب رقم العميل. انسخ الرسالة وأرسلها بنفسك.')
            : phone
              ? tr('رقم العميل المسجل غير صالح لواتساب.')
              : tr('لا يوجد رقم هاتف لهذا العميل.')}{' '}
          <Link href="/sales/customers">{tr('افتح شاشة العملاء')}</Link>
        </p>
      ) : null}
      <p role="status" className="t-muted">
        {copied}
      </p>
    </Dialog>
  );
}
