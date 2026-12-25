'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { pricesWithTax } from '../../lib/journey';
import { useSession } from '../../lib/session';
import { MONEY } from '../sales/amounts';
import { latin, Messages, useAction, useLoad } from '../sales/common';
import { Field, SelectField } from '../ui';
import { SHOP, type Coupon } from './data';

const PATH = `${SHOP}/coupons`;

export function Coupons({ manage }: { manage: boolean }) {
  // Such a shop's amount comes off what the buyer pays, as long as its prices carry the tax.
  const inclusive = pricesWithTax(useSession().access.company.sector);
  const list = useLoad(() => api<Coupon[]>(PATH), 'coupons');
  const blank = { code: '', kind: 'percent' as Coupon['kind'], value: '', max: '', until: '' };
  const [form, setForm] = useState(blank);
  const set = (patch: Partial<typeof blank>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useAction();
  const valid =
    /^[\p{L}\p{N}_-]{4,40}$/u.test(form.code.trim()) &&
    MONEY.test(form.value) &&
    /[1-9]/.test(form.value) &&
    /^([1-9]\d{0,5})?$/.test(form.max);
  const write = (path: string, method: 'POST' | 'PUT', body: object) =>
    run(async () => {
      await api(path, { method, body });
      list.reload();
    });

  return (
    <section className="t-panel" style={{ maxWidth: 860 }} aria-label={tr('الكوبونات')}>
      <div className="t-panel-h">
        <h2>{tr('الكوبونات')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        <Messages error={error ?? list.error} />
        {(list.data ?? []).map(({ id, used, ...c }) => (
          <div key={id} className="t-row">
            <b dir="ltr">{c.code}</b>
            <span className="t-num">{c.kind === 'percent' ? `${c.value}%` : c.value}</span>
            <span className="t-muted">
              {tr('استُخدم {used}', { used })}
              {c.maxUses ? tr(' من {max}', { max: c.maxUses }) : ''}
              {c.expiresOn ? tr(' · حتى {date}', { date: c.expiresOn }) : ''}
            </span>
            {manage ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm t-push"
                disabled={busy}
                onClick={() => void write(`${PATH}/${id}`, 'PUT', { ...c, isActive: !c.isActive })}
              >
                {c.isActive ? tr('إيقاف') : tr('تفعيل')}
              </button>
            ) : null}
          </div>
        ))}
        {manage ? (
          <>
            <Field
              label={tr('رمز الكوبون')}
              dir="ltr"
              maxLength={40}
              value={form.code}
              onChange={(e) => set({ code: e.target.value })}
            />
            <SelectField
              label={tr('نوع الخصم')}
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as Coupon['kind'] })}
            >
              <option value="percent">{tr('نسبة مئوية')}</option>
              <option value="amount">{inclusive ? tr('مبلغ ثابت') : tr('مبلغ قبل الضريبة')}</option>
            </SelectField>
            <Field
              label={tr('قيمة الخصم')}
              inputMode="decimal"
              dir="ltr"
              value={form.value}
              onChange={(e) => set({ value: latin(e.target.value) })}
            />
            <Field
              label={tr('أقصى عدد استخدامات (اختياري)')}
              inputMode="numeric"
              dir="ltr"
              value={form.max}
              onChange={(e) => set({ max: latin(e.target.value) })}
            />
            <Field
              label={tr('آخر يوم للكوبون (اختياري)')}
              type="date"
              value={form.until}
              onChange={(e) => set({ until: e.target.value })}
            />
            <button
              type="button"
              className="t-btn t-btn-secondary"
              style={{ justifySelf: 'start' }}
              disabled={busy || !valid}
              onClick={() =>
                void write(PATH, 'POST', {
                  code: form.code.trim(),
                  kind: form.kind,
                  value: form.value,
                  maxUses: form.max ? Number(form.max) : null,
                  expiresOn: form.until || null,
                }).then(() => setForm(blank))
              }
            >
              {tr('إضافة كوبون')}
            </button>
          </>
        ) : null}
      </div>
    </section>
  );
}
