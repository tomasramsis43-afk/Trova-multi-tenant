'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { currencyLabel, formatAmount } from '../../lib/format';
import { BILLING_INTERVAL, MODULE_NAME, SUBSCRIPTION_ACTION } from '../../lib/labels';
import {
  nextPeriodEnd,
  type CompanyDetail,
  type PlatformPlan,
  type SubAction,
} from '../../lib/platform';
import { Alert, Dialog, Field, Loading, SelectField } from '../ui';

const EFFECT: Record<SubAction, string> = {
  activate: 'تُفتح الشركة للعمل بوحدات الباقة وحد مستخدميها حتى آخر يوم في الفترة، ثم مهلة 7 أيام.',
  discount: 'نسبة تُخصم من سعر الاشتراك المدفوع إلكترونيًا من الآن. صفر يلغي الخصم.',
  extend_trial: 'تُضاف الأيام إلى نهاية التجربة، أو تبدأ من الآن إذا كانت منتهية.',
  suspend: 'تصبح الشركة للعرض والتصدير فقط من الآن، ويبدأ عدّ 90 يومًا قبل موعد حذف البيانات.',
  cancel: 'يُلغى الاشتراك وتصبح الشركة للعرض والتصدير فقط، ويبدأ عدّ 90 يومًا قبل موعد حذف البيانات.',
};

export function SubscriptionDialog({
  action,
  company,
  onClose,
  onDone,
}: {
  action: SubAction;
  company: CompanyDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [plans, setPlans] = useState<PlatformPlan[] | null>(null);
  const [planId, setPlanId] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [days, setDays] = useState('14');
  const [percent, setPercent] = useState(company.subscription?.discountPercent ?? '0');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activating = action === 'activate';
  const danger = action === 'suspend' || action === 'cancel';
  const current = company.subscription;
  const plan = plans?.find((p) => p.id === planId);

  useEffect(() => {
    if (!activating) return;
    let gone = false;
    api<PlatformPlan[]>('/v1/platform/plans').then(
      (all) => {
        if (gone) return;
        const usable = all.filter((p) => p.isActive && p.countryCode === company.countryCode);
        setPlans(usable);
        const first =
          usable.find((p) => p.id === current?.plan?.id) ??
          (usable.length === 1 ? usable[0] : undefined);
        if (first) {
          setPlanId(first.id);
          setPeriodEnd(nextPeriodEnd(first.billingInterval, current?.currentPeriodEnd ?? null));
        }
      },
      (err) => {
        if (!gone) setError(messageFor(err));
      },
    );
    return () => {
      gone = true;
    };
  }, [activating, company.countryCode, current?.plan?.id, current?.currentPeriodEnd]);

  function pick(id: string) {
    setPlanId(id);
    const p = plans?.find((x) => x.id === id);
    if (p) setPeriodEnd(nextPeriodEnd(p.billingInterval, current?.currentPeriodEnd ?? null));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setError('اكتب سببًا من 3 أحرف على الأقل.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/platform/companies/${company.id}/subscription`, {
        method: 'POST',
        body: {
          action,
          reason: reason.trim(),
          // The chosen day is the last paid day, so the period runs to its end.
          ...(activating
            ? { planId, periodEnd: `${periodEnd}T23:59:59.000Z`, paymentRef: paymentRef.trim() }
            : {}),
          ...(action === 'extend_trial' ? { days: Number(days) } : {}),
          ...(action === 'discount' ? { percent } : {}),
        },
      });
      onDone();
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  const dropped = plan ? company.modules.filter((m) => !plan.modules.includes(m)) : [];
  const noPlans = activating && plans?.length === 0;
  return (
    <Dialog
      title={`${SUBSCRIPTION_ACTION[action]}: ${company.legalName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            رجوع
          </button>
          <button
            type="submit"
            form="sub-form"
            className={`t-btn ${danger ? 't-btn-danger' : 't-btn-primary'}`}
            disabled={busy || (activating && !plan)}
          >
            {SUBSCRIPTION_ACTION[action]}
          </button>
        </>
      }
    >
      <form id="sub-form" onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        <p className="t-muted" style={{ margin: 0 }}>
          {EFFECT[action]}
        </p>
        {error ? <Alert tone="bad" title={error} /> : null}
        {activating && !plans && !error ? <Loading /> : null}
        {noPlans ? (
          <Alert tone="warn" title="لا توجد باقة منشورة لدولة هذه الشركة.">
            <Link href="/platform/plans">أضف باقة أو انشرها أولًا</Link>
          </Alert>
        ) : null}
        {activating && plans?.length ? (
          <>
            <SelectField
              label="الباقة"
              value={planId}
              onChange={(e) => pick(e.target.value)}
              required
            >
              <option value="">اختر باقة</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameAr} ({formatAmount(p.basePrice)} {currencyLabel(p.currency)}{' '}
                  {BILLING_INTERVAL[p.billingInterval]})
                </option>
              ))}
            </SelectField>
            {plan && plan.maxUsers !== null && plan.maxUsers < company.activeUsers ? (
              <Alert
                tone="warn"
                title={`في الشركة ${company.activeUsers} مستخدمين والباقة تسمح بـ ${plan.maxUsers}. لن تستطيع دعوة أحد حتى ينخفض العدد.`}
              />
            ) : null}
            {dropped.length > 0 ? (
              <Alert
                tone="warn"
                title={`ستتوقف وحدات مفتوحة الآن: ${dropped.map((m) => MODULE_NAME[m] ?? m).join('، ')}`}
              />
            ) : null}
            <Field
              label="آخر يوم مدفوع"
              type="date"
              value={periodEnd}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setPeriodEnd(e.target.value)}
              required
            />
            <Field
              label="مرجع الدفع"
              hint="رقم التحويل أو الإيصال"
              value={paymentRef}
              onChange={(e) => setPaymentRef(e.target.value)}
              required
              pattern=".*\S.*"
              maxLength={200}
            />
          </>
        ) : null}
        {action === 'discount' ? (
          <Field
            label="نسبة الخصم %"
            type="number"
            min={0}
            max={100}
            step="0.01"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            required
          />
        ) : null}
        {action === 'extend_trial' ? (
          <Field
            label="عدد الأيام"
            type="number"
            min={1}
            max={60}
            step={1}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            required
          />
        ) : null}
        {noPlans ? null : (
          <Field
            label="السبب"
            hint="يُحفظ في سجل العمليات ولا يظهر للشركة"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={3}
            maxLength={500}
          />
        )}
      </form>
    </Dialog>
  );
}
