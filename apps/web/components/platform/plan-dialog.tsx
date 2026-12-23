'use client';

import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { currencyLabel } from '../../lib/format';
import { MODULE_CHOICES, MODULE_NAME } from '../../lib/labels';
import { COUNTRY, type PlatformPlan } from '../../lib/platform';
import { latin } from '../inventory/common';
import { Alert, Dialog, Field, SelectField } from '../ui';

const PRICE = /^\d{1,10}(\.\d{1,2})?$/;
const COUNT = /^[1-9]\d{0,3}$|^10000$/;

export function PlanDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan: PlatformPlan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState({
    key: plan?.key ?? '',
    nameAr: plan?.nameAr ?? '',
    nameEn: plan?.nameEn ?? '',
    countryCode: plan?.countryCode ?? 'SA',
    currency: plan?.currency ?? 'SAR',
    // Prices are the owner's decision: nothing is suggested.
    basePrice: plan?.basePrice ?? '',
    perUserPrice: plan?.perUserPrice ?? '',
    includedUsers: plan ? String(plan.includedUsers) : '',
    maxUsers: plan?.maxUsers != null ? String(plan.maxUsers) : '',
    billingInterval: plan?.billingInterval ?? 'month',
    // A new plan stays a draft until it is published on purpose.
    isActive: plan?.isActive ?? false,
  });
  const [modules, setModules] = useState<Set<string>>(new Set(plan?.modules ?? []));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((old) => ({ ...old, ...patch }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const basePrice = latin(f.basePrice);
    const perUserPrice = latin(f.perUserPrice);
    const included = latin(f.includedUsers);
    const max = latin(f.maxUsers);
    if (!PRICE.test(basePrice) || !PRICE.test(perUserPrice)) {
      setError('اكتب السعر رقمًا بحد أقصى خانتين عشريتين.');
      return;
    }
    if (!COUNT.test(included) || (max && !COUNT.test(max))) {
      setError('عدد المستخدمين رقم صحيح من 1 إلى 10000.');
      return;
    }
    if (max && Number(max) < Number(included)) {
      setError(messageFor(new ApiError(400, 'PLAN_LIMITS_INVALID')));
      return;
    }
    const body = {
      nameAr: f.nameAr.trim(),
      nameEn: f.nameEn.trim(),
      currency: f.currency,
      basePrice,
      perUserPrice,
      includedUsers: Number(included),
      maxUsers: max ? Number(max) : null,
      modules: MODULE_CHOICES.filter((m) => modules.has(m)),
      billingInterval: f.billingInterval,
      isActive: f.isActive,
    };
    setBusy(true);
    setError(null);
    try {
      if (plan) await api(`/v1/platform/plans/${plan.id}`, { method: 'PATCH', body });
      else
        await api('/v1/platform/plans', {
          method: 'POST',
          body: { ...body, key: f.key.trim(), countryCode: f.countryCode },
        });
      onSaved();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={plan ? `تعديل ${plan.nameAr}` : 'باقة جديدة'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إلغاء
          </button>
          <button type="submit" form="plan-form" className="t-btn t-btn-primary" disabled={busy}>
            {f.isActive ? (plan?.isActive ? 'حفظ' : 'حفظ ونشر') : 'حفظ كمسودة'}
          </button>
        </>
      }
    >
      <form id="plan-form" onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        {plan ? (
          <p className="t-muted" style={{ margin: 0 }}>
            الشركات المفعّلة تحتفظ بوحداتها وحد مستخدميها حتى تجديدها.
          </p>
        ) : null}
        <div className="t-grid-2">
          <Field
            label="الاسم بالعربية"
            value={f.nameAr}
            onChange={(e) => set({ nameAr: e.target.value })}
            required
            maxLength={80}
          />
          <Field
            label="الاسم بالإنجليزية"
            value={f.nameEn}
            onChange={(e) => set({ nameEn: e.target.value })}
            required
            maxLength={80}
            dir="ltr"
          />
          <Field
            label="المعرّف"
            hint="حروف إنجليزية صغيرة وأرقام و _، ولا يتغير بعد الحفظ"
            value={f.key}
            onChange={(e) => set({ key: e.target.value })}
            disabled={!!plan}
            required
            pattern="[a-z][a-z0-9_]{1,40}"
            dir="ltr"
          />
          <SelectField
            label="الدولة"
            value={f.countryCode}
            disabled={!!plan}
            onChange={(e) => {
              const countryCode = e.target.value as 'SA' | 'EG';
              set({ countryCode, currency: countryCode === 'EG' ? 'EGP' : 'SAR' });
            }}
          >
            {Object.entries(COUNTRY).map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="العملة"
            value={f.currency}
            onChange={(e) => set({ currency: e.target.value })}
          >
            {['SAR', 'EGP', 'USD'].map((c) => (
              <option key={c} value={c}>
                {c} ({currencyLabel(c)})
              </option>
            ))}
          </SelectField>
          <SelectField
            label="الدفع"
            value={f.billingInterval}
            onChange={(e) => set({ billingInterval: e.target.value })}
          >
            <option value="month">شهري</option>
            <option value="year">سنوي</option>
          </SelectField>
          <Field
            label="السعر الأساسي"
            value={f.basePrice}
            onChange={(e) => set({ basePrice: e.target.value })}
            required
            inputMode="decimal"
            dir="ltr"
          />
          <Field
            label="سعر المستخدم الإضافي"
            value={f.perUserPrice}
            onChange={(e) => set({ perUserPrice: e.target.value })}
            required
            inputMode="decimal"
            dir="ltr"
          />
          <Field
            label="المستخدمون ضمن السعر"
            value={f.includedUsers}
            onChange={(e) => set({ includedUsers: e.target.value })}
            required
            inputMode="numeric"
            dir="ltr"
          />
          <Field
            label="الحد الأقصى للمستخدمين"
            hint="اتركه فارغًا لعدد غير محدود"
            value={f.maxUsers}
            onChange={(e) => set({ maxUsers: e.target.value })}
            inputMode="numeric"
            dir="ltr"
          />
        </div>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="t-label" style={{ marginBottom: 6 }}>
            الوحدات
          </legend>
          <div className="t-row">
            {MODULE_CHOICES.map((m) => (
              <label key={m} className="t-check">
                <input
                  type="checkbox"
                  checked={modules.has(m)}
                  onChange={() =>
                    setModules((old) => {
                      const n = new Set(old);
                      if (!n.delete(m)) n.add(m);
                      return n;
                    })
                  }
                />
                {MODULE_NAME[m]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="t-check">
          <input
            type="checkbox"
            checked={f.isActive}
            onChange={(e) => set({ isActive: e.target.checked })}
          />
          منشورة: السعر يظهر للعامة ويمكن تفعيل الشركات عليها
        </label>
      </form>
    </Dialog>
  );
}
