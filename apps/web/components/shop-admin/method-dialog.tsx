'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { MONEY } from '../sales/amounts';
import { latin, Messages, useAction, useMoney } from '../sales/common';
import { Check } from '../site-admin/fields';
import { Dialog, Field, SelectField } from '../ui';
import { SHOP, type DeliveryKind, type DeliveryMethod } from './data';
import { tr } from '../../lib/i18n';

const METHODS = `${SHOP}/delivery-methods`;

export function MethodDialog({
  method,
  onClose,
  onSaved,
}: {
  method: DeliveryMethod | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currency } = useMoney();
  const [form, setForm] = useState({
    name: method?.name ?? '',
    kind: method?.kind ?? ('delivery' as DeliveryKind),
    fee: method?.fee ?? '0',
    // A new fee is what the buyer pays; one saved earlier keeps its meaning.
    feeIncludesTax: method?.kind === 'delivery' ? (method.feeIncludesTax ?? false) : true,
    freeOver: method?.freeOver ?? '',
    note: method?.note ?? '',
    isActive: method?.isActive ?? true,
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useAction();
  const pickup = form.kind === 'pickup';
  const feeOk = pickup || MONEY.test(form.fee);
  const freeOk = pickup || !form.freeOver || MONEY.test(form.freeOver);
  const valid = Boolean(form.name.trim()) && feeOk && freeOk;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    await run(async () => {
      await api(method ? `${METHODS}/${method.id}` : METHODS, {
        method: method ? 'PATCH' : 'POST',
        body: {
          name: form.name.trim(),
          kind: form.kind,
          fee: pickup ? '0' : form.fee,
          // A server not yet redeployed refuses the field, and never sends it on a saved method.
          ...(pickup || (method && method.feeIncludesTax === undefined)
            ? {}
            : { feeIncludesTax: form.feeIncludesTax }),
          freeOver: pickup ? null : form.freeOver || null,
          note: form.note.trim() || null,
          isActive: form.isActive,
        },
      });
      onSaved();
    });
  }

  return (
    <Dialog
      title={method ? tr('تعديل طريقة التوصيل') : tr('طريقة توصيل جديدة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="method-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {tr('حفظ الطريقة')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="method-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('اسم الطريقة')}
          required
          maxLength={80}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <SelectField
          label={tr('النوع')}
          value={form.kind}
          onChange={(e) => set({ kind: e.target.value as DeliveryKind })}
        >
          <option value="delivery">{tr('توصيل للعميل')}</option>
          <option value="pickup">{tr('استلام من المحل')}</option>
        </SelectField>
        {pickup ? null : (
          <>
            <Field
              label={
                form.feeIncludesTax
                  ? tr('الرسوم شاملة الضريبة ({currency})', { currency })
                  : tr('الرسوم قبل الضريبة ({currency})', { currency })
              }
              hint={
                form.feeIncludesTax
                  ? tr('هذا ما يدفعه العميل للتوصيل.')
                  : tr('يظهر السعر شامل الضريبة في القائمة بعد الحفظ.')
              }
              inputMode="decimal"
              dir="ltr"
              value={form.fee}
              error={feeOk ? null : tr('مبلغ غير صحيح')}
              onChange={(e) => set({ fee: latin(e.target.value) })}
            />
            <Check
              label={tr('الرسوم شاملة الضريبة')}
              checked={form.feeIncludesTax}
              onChange={(feeIncludesTax) => set({ feeIncludesTax })}
            />
            <Field
              label={tr('مجاني عندما تبلغ البضاعة شاملة الضريبة (اختياري)')}
              inputMode="decimal"
              dir="ltr"
              value={form.freeOver}
              error={freeOk ? null : tr('مبلغ غير صحيح')}
              onChange={(e) => set({ freeOver: latin(e.target.value) })}
            />
          </>
        )}
        <Field
          label={tr('ملاحظة للعميل')}
          maxLength={300}
          value={form.note}
          onChange={(e) => set({ note: e.target.value })}
        />
        <Check
          label={tr('مفعّلة')}
          checked={form.isActive}
          onChange={(isActive) => set({ isActive })}
        />
      </form>
    </Dialog>
  );
}
