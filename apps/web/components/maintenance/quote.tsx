'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { pricesWithTax } from '../../lib/journey';
import { today } from '../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import { isExactAmount } from '../sales/amounts';
import { latin } from '../inventory/common';
import { ConfirmDialog, DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MNT,
  TextArea,
  useMntAccess,
  useMntSave,
  type Order,
  type Quote,
} from './data';

export const QUOTE_STATE = {
  pending: { label: 'بانتظار موافقة العميل', tone: 'is-warn' },
  approved: { label: 'وافق العميل', tone: 'is-ok' },
  rejected: { label: 'رفض العميل', tone: 'is-bad' },
} as const;

const METHODS = { in_person: 'حضوريًا', phone: 'هاتفيًا', message: 'برسالة' } as const;

const QTY = /^\d{1,6}(\.\d{1,4})?$/;
const inDays = (n: number) =>
  new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function NewQuote({
  order,
  onClose,
  onDone,
}: {
  order: Order;
  onClose: () => void;
  onDone: () => void;
}) {
  const { access } = useMntAccess();
  const currency = access.company.baseCurrency;
  const taxes = useLoad(
    () => api<{ id: string; nameAr: string; isActive: boolean }[]>('/v1/sales/tax-codes'),
    '',
    MAINTENANCE_ERRORS,
  );
  const [lines, setLines] = useState([{ description: '', qty: '1', unitPrice: '' }]);
  const [tax, setTax] = useState('');
  const [inclusive, setInclusive] = useState(pricesWithTax(access.company.sector));
  const [validUntil, setValidUntil] = useState(inDays(7));
  const [notes, setNotes] = useState('');
  const { busy, failure, save } = useMntSave();
  const change = (i: number, key: 'description' | 'qty' | 'unitPrice', value: string) =>
    setLines((all) => all.map((l, n) => (n === i ? { ...l, [key]: value } : l)));
  const valid =
    Boolean(tax && validUntil) &&
    lines.every(
      (l) => l.description.trim() && QTY.test(l.qty) && isExactAmount(l.unitPrice, currency),
    );
  return (
    <Dialog
      wide
      title={tr('عرض سعر للإصلاح')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('حفظ العرض')}
          disabled={busy || !valid}
          onSave={() =>
            void save(async () => {
              await api(`${MNT}/orders/${order.id}/quote`, {
                method: 'POST',
                body: {
                  lines: lines.map((l) => ({ ...l, description: l.description.trim() })),
                  taxCodeId: tax,
                  pricesIncludeTax: inclusive,
                  validUntil,
                  ...(notes.trim() ? { notes: notes.trim() } : {}),
                },
              });
              onDone();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      {!taxes.data ? (
        <Pending error={taxes.error} retry={taxes.reload} />
      ) : (
        <>
          {lines.map((l, i) => (
            <div key={i} style={grid}>
              <Field
                label={tr('بيان البند {n}', { n: i + 1 })}
                value={l.description}
                maxLength={200}
                onChange={(e) => change(i, 'description', e.target.value)}
              />
              <Field
                label={tr('كمية البند {n}', { n: i + 1 })}
                inputMode="decimal"
                dir="ltr"
                value={l.qty}
                onChange={(e) => change(i, 'qty', latin(e.target.value))}
              />
              <Field
                label={tr('سعر البند {n}', { n: i + 1 })}
                inputMode="decimal"
                dir="ltr"
                value={l.unitPrice}
                onChange={(e) => change(i, 'unitPrice', latin(e.target.value))}
              />
            </div>
          ))}
          <div className="t-row">
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              disabled={lines.length >= 50}
              onClick={() => setLines((a) => [...a, { description: '', qty: '1', unitPrice: '' }])}
            >
              {tr('إضافة بند')}
            </button>
            {lines.length > 1 ? (
              <button
                type="button"
                className="t-btn t-btn-danger-quiet t-btn-sm"
                onClick={() => setLines((a) => a.slice(0, -1))}
              >
                {tr('حذف آخر بند')}
              </button>
            ) : null}
          </div>
          <div style={grid}>
            <SelectField
              label={tr('رمز الضريبة')}
              value={tax}
              onChange={(e) => setTax(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              {taxes.data
                .filter((t) => t.isActive)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nameAr}
                  </option>
                ))}
            </SelectField>
            <Field
              label={tr('العرض ساري حتى')}
              type="date"
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
            />
            <label className="t-row">
              <input
                type="checkbox"
                checked={inclusive}
                onChange={(e) => setInclusive(e.target.checked)}
              />
              {tr('الأسعار شاملة الضريبة')}
            </label>
          </div>
          <TextArea
            label={tr('ملاحظات للعميل')}
            value={notes}
            maxLength={1000}
            onChange={(e) => setNotes(e.target.value)}
          />
        </>
      )}
    </Dialog>
  );
}

function Approve({
  order,
  quote,
  onClose,
  onDone,
}: {
  order: Order;
  quote: Quote;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(order.customer?.nameAr ?? '');
  const [method, setMethod] = useState<keyof typeof METHODS>('in_person');
  const { busy, failure, save } = useMntSave();
  return (
    <Dialog
      title={tr('تسجيل موافقة العميل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تسجيل الموافقة')}
          disabled={busy || !name.trim()}
          onSave={() =>
            void save(async () => {
              await api(`${MNT}/orders/${order.id}/quote/${quote.id}/decision`, {
                method: 'POST',
                body: { approved: true, approverName: name.trim(), method },
              });
              onDone();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <Field
        label={tr('اسم من وافق')}
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField
        label={tr('طريقة الموافقة')}
        value={method}
        onChange={(e) => setMethod(e.target.value as keyof typeof METHODS)}
      >
        {Object.entries(METHODS).map(([id, label]) => (
          <option key={id} value={id}>
            {tr(label)}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}

/** The quote on an order: what it says, the customer's answer, and what may be done next. */
export function QuoteSection({
  order,
  onChange,
  onPrint,
}: {
  order: Order;
  onChange: () => void;
  onPrint: () => void;
}) {
  const { access } = useMntAccess();
  const currency = access.company.baseCurrency;
  const [asking, setAsking] = useState<'new' | 'approve' | 'reject' | 'withdraw' | null>(null);
  const { busy, failure, save } = useMntSave();
  // Absent on a server that has not been redeployed.
  if (order.quote === undefined || !order.customer) return null;
  const q = order.quote && 'total' in order.quote ? order.quote : null;
  const open = order.status === 'open' || order.status === 'in_progress';
  const manage = order.can.manage && access.subscription.writable;
  const canWrite = manage && open && (!order.quote || order.quote.status === 'rejected');
  if (!order.quote && !canWrite) return null;
  const done = () => {
    setAsking(null);
    onChange();
  };
  const state = order.quote ? QUOTE_STATE[order.quote.status] : null;
  const act = (body: object | null) =>
    void save(async () => {
      const path = `${MNT}/orders/${order.id}/quote/${q!.id}`;
      await api(body ? `${path}/decision` : path, {
        method: body ? 'POST' : 'DELETE',
        ...(body ? { body } : {}),
      });
      done();
    });
  return (
    <section className="t-panel" aria-label={tr('عرض السعر')}>
      <div className="t-panel-h">
        <h2>{tr('عرض السعر')}</h2>
        {state ? <span className={`t-badge ${state.tone}`}>{tr(state.label)}</span> : null}
        <div className="t-row t-push">
          {canWrite ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              onClick={() => setAsking('new')}
            >
              {tr('عرض سعر جديد')}
            </button>
          ) : null}
          {q ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={onPrint}>
              {tr('طباعة العرض')}
            </button>
          ) : null}
        </div>
      </div>
      <div className="t-panel-b">
        <FailureAlert failure={failure} />
        {q ? (
          <>
            <ul>
              {q.lines.map((l, i) => (
                <li key={i}>
                  {l.description} · {l.qty} × {formatAmount(l.unitPrice)}
                </li>
              ))}
            </ul>
            <p>
              <b>
                {tr('الإجمالي شامل الضريبة')}: {formatAmount(q.total)} {currency}
              </b>
            </p>
            <p className="t-muted">
              {tr('العرض ساري حتى')} {formatDate(q.validUntil)}
              {q.status === 'approved' && q.approverName
                ? ` · ${tr('وافق')}: ${q.approverName} (${tr(METHODS[q.method!])})`
                : ''}
              {q.status === 'rejected' && q.reason ? ` · ${q.reason}` : ''}
            </p>
            {manage && open && q.status !== 'rejected' ? (
              <div className="t-row">
                {q.status === 'pending' ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-primary"
                      onClick={() => setAsking('approve')}
                    >
                      {tr('تسجيل موافقة العميل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => setAsking('withdraw')}
                    >
                      {tr('سحب العرض')}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  onClick={() => setAsking('reject')}
                >
                  {tr('تسجيل رفض العميل')}
                </button>
              </div>
            ) : null}
          </>
        ) : order.quote?.status === 'pending' ? (
          <p>{tr('لا يبدأ العمل قبل موافقة العميل على عرض السعر.')}</p>
        ) : null}
      </div>
      {asking === 'new' ? (
        <NewQuote order={order} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'approve' && q ? (
        <Approve order={order} quote={q} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'reject' || asking === 'withdraw' ? (
        <ConfirmDialog
          title={asking === 'reject' ? tr('تسجيل رفض العميل') : tr('سحب العرض')}
          confirm={asking === 'reject' ? tr('تسجيل الرفض') : tr('سحب العرض')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => act(asking === 'reject' ? { approved: false } : null)}
        >
          {asking === 'reject'
            ? tr('يبقى العرض المرفوض في سجل الأمر، ويمكنك كتابة عرض جديد.')
            : tr('يُحذف العرض الذي لم يرد عليه العميل، لتكتبه من جديد.')}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/** The quote as the customer is handed it. */
export function QuotePaper({
  order,
  quote: q,
  seller,
}: {
  order: Order;
  quote: Quote;
  seller: ReturnType<typeof useSeller>;
}) {
  const { access } = useMntAccess();
  return (
    <PrintPortal page="size: A4; margin: 14mm">
      <div style={{ fontSize: 13, color: '#111' }}>
        <h1 style={{ fontSize: 20, textAlign: 'center' }}>{tr('عرض سعر صيانة')}</h1>
        <p>
          <b>{seller.tradeName ?? seller.legalName}</b>
          {seller.vatNumber ? ` · ${tr('الرقم الضريبي')} ${seller.vatNumber}` : ''}
        </p>
        <p>
          <span dir="ltr">{order.number}</span> · {order.title}
        </p>
        <p>
          {tr('العميل')}: {order.customer?.nameAr}
        </p>
        <p>
          {tr('المعدة')}: {order.equipment.name}
        </p>
        <table style={{ width: '100%', borderCollapse: 'collapse' }} border={1} cellPadding={4}>
          <thead>
            <tr>
              <th>{tr('البيان')}</th>
              <th>{tr('الكمية')}</th>
              <th>{q.pricesIncludeTax ? tr('السعر شامل الضريبة') : tr('السعر قبل الضريبة')}</th>
            </tr>
          </thead>
          <tbody>
            {q.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.description}</td>
                <td>{l.qty}</td>
                <td>{formatAmount(l.unitPrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          {tr('قبل الضريبة')}: {formatAmount(q.net)} · {tr('الضريبة')}: {formatAmount(q.tax)}
        </p>
        <p>
          <b>
            {tr('الإجمالي شامل الضريبة')}: {formatAmount(q.total)} {access.company.baseCurrency}
          </b>
        </p>
        <p>
          {tr('العرض ساري حتى')} {formatDate(q.validUntil)}
        </p>
        {q.notes ? <p style={{ whiteSpace: 'pre-wrap' }}>{q.notes}</p> : null}
        <p style={{ marginTop: 40 }}>{tr('توقيع العميل بالموافقة')}: ________________</p>
      </div>
    </PrintPortal>
  );
}
