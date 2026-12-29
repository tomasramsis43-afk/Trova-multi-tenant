'use client';

import { useState } from 'react';
import { add, compare } from '@trova/money';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { ASSETS_ERRORS } from '../../lib/messages/assets';
import { useSession } from '../../lib/session';
import {
  AccountOptions,
  DialogButtons,
  Pending,
  errorText,
  exact,
  grid,
  loadAccounts,
  useLoad,
} from '../purchases/common';
import type { Branch, Category } from './types';
import { tr, nameOf } from '../../lib/i18n';

export function NewAsset({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const currency = useSession().access.company.baseCurrency;
  const lookups = useLoad(
    async () => {
      const [categories, branches, accounts] = await Promise.all([
        api<Category[]>('/v1/fixed-assets/categories'),
        api<Branch[]>('/v1/branches'),
        loadAccounts(),
      ]);
      return { categories, branches: branches.filter((b) => b.isActive), accounts };
    },
    '',
    ASSETS_ERRORS,
  );
  const [kind, setKind] = useState<'acquire' | 'existing'>('acquire');
  const [f, setF] = useState({
    categoryId: '',
    branchId: '',
    code: '',
    name: '',
    acquisitionDate: today(),
    cost: '',
    salvage: '',
    life: '',
    sourceAccountId: '',
    vat: '',
    accumulated: '',
    months: '',
    start: '',
  });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => {
    setF((x) => ({ ...x, ...patch }));
    setConfirming(false);
  };

  const branches = lookups.data?.branches ?? [];
  const branch = f.branchId || (branches.length === 1 ? branches[0]!.id : '');
  const acquire = kind === 'acquire';
  const cost = f.cost.trim();
  const salvage = f.salvage.trim() || '0';
  const vat = (acquire && f.vat.trim()) || '0';
  const accumulated = (!acquire && f.accumulated.trim()) || '0';
  const months = (!acquire && f.months.trim()) || '0';
  const amounts = [cost, salvage, vat, accumulated].every((v) => exact(v, currency));
  const fits = amounts && compare(cost, '0') > 0 && compare(add(salvage, accumulated), cost) <= 0;
  const life = f.life.trim();
  const valid =
    !!f.categoryId &&
    !!branch &&
    /^[0-9A-Za-z._-]{1,40}$/.test(f.code.trim()) &&
    !!f.name.trim() &&
    !!f.acquisitionDate &&
    fits &&
    (!life || (/^\d{1,4}$/.test(life) && Number(life) >= 1 && Number(life) <= 1200)) &&
    /^\d{1,4}$/.test(months) &&
    Number(months) <= 1200 &&
    (!acquire || !!f.sourceAccountId);

  async function save() {
    // A purchase writes a journal entry, so it is confirmed first.
    if (acquire && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    try {
      await api('/v1/fixed-assets/assets', {
        method: 'POST',
        body: {
          categoryId: f.categoryId,
          branchId: branch,
          code: f.code.trim(),
          name: f.name.trim(),
          acquisitionDate: f.acquisitionDate,
          cost,
          salvageValue: salvage,
          usefulLifeMonths: life ? Number(life) : undefined,
          ...(acquire
            ? { sourceAccountId: f.sourceAccountId, vatAmount: vat }
            : {
                openingAccumulated: accumulated,
                openingMonths: Number(months),
                depreciationStart: f.start || undefined,
              }),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
      setBusy(false);
      setConfirming(false);
    }
  }

  const num = (label: string, key: 'cost' | 'salvage' | 'vat' | 'accumulated') => (
    <Field
      label={label}
      inputMode="decimal"
      dir="ltr"
      value={f[key]}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );

  return (
    <Dialog
      wide
      title={tr('أصل جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !valid}
          label={confirming ? tr('تأكيد الشراء والترحيل') : tr('حفظ')}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!lookups.data ? (
        <Pending error={lookups.error} retry={lookups.reload} />
      ) : (
        <>
          <div className="t-seg" role="group" aria-label={tr('نوع التسجيل')}>
            {(
              [
                ['acquire', tr('شراء جديد')],
                ['existing', tr('أصل قائم')],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value);
                  setConfirming(false);
                }}
              >
                {text}
              </button>
            ))}
          </div>
          {lookups.data.categories.length === 0 ? (
            <Alert tone="warn" title={tr('أنشئ فئة أصول أولًا من صفحة فئات الأصول.')} />
          ) : null}
          <div style={grid}>
            <SelectField
              label={tr('الفئة')}
              value={f.categoryId}
              onChange={(e) => set({ categoryId: e.target.value })}
            >
              <option value="">{tr('اختر الفئة')}</option>
              {lookups.data.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} {nameOf(c)}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('الفرع')}
              value={branch}
              onChange={(e) => set({ branchId: e.target.value })}
            >
              <option value="">{tr('اختر الفرع')}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {nameOf(b)}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('رمز الأصل')}
              dir="ltr"
              maxLength={40}
              value={f.code}
              onChange={(e) => set({ code: e.target.value })}
            />
            <Field
              label={tr('اسم الأصل')}
              maxLength={200}
              value={f.name}
              onChange={(e) => set({ name: e.target.value })}
            />
            <Field
              label={tr('تاريخ الاقتناء')}
              type="date"
              value={f.acquisitionDate}
              onChange={(e) => set({ acquisitionDate: e.target.value })}
            />
            {num(tr('التكلفة قبل الضريبة'), 'cost')}
            {num(tr('القيمة المتبقية'), 'salvage')}
            <Field
              label={tr('العمر بالأشهر (فارغ: عمر الفئة)')}
              inputMode="numeric"
              dir="ltr"
              value={f.life}
              onChange={(e) => set({ life: e.target.value })}
            />
            {acquire ? (
              <>
                <SelectField
                  label={tr('حساب الدفع أو الاستحقاق')}
                  value={f.sourceAccountId}
                  onChange={(e) => set({ sourceAccountId: e.target.value })}
                >
                  <AccountOptions accounts={lookups.data.accounts} />
                </SelectField>
                {num(tr('ضريبة القيمة المضافة'), 'vat')}
              </>
            ) : (
              <>
                {num(tr('الإهلاك المتراكم سابقًا'), 'accumulated')}
                <Field
                  label={tr('الأشهر المهلكة سابقًا')}
                  inputMode="numeric"
                  dir="ltr"
                  value={f.months}
                  onChange={(e) => set({ months: e.target.value })}
                />
                <Field
                  label={tr('بداية الإهلاك')}
                  type="date"
                  value={f.start}
                  onChange={(e) => set({ start: e.target.value })}
                />
              </>
            )}
          </div>
          {cost && !fits ? <Alert tone="warn" title={tr(ASSETS_ERRORS.AMOUNT_INVALID!)} /> : null}
          {confirming ? <Alert tone="warn" title={tr('سيُرحَّل قيد الشراء فورًا.')} /> : null}
        </>
      )}
    </Dialog>
  );
}
