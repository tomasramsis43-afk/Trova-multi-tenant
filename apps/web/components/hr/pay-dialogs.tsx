'use client';

import { add, compare } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import {
  AccountOptions,
  DialogButtons,
  exact,
  grid,
  loadAccounts,
  positive,
  useLoad,
} from '../purchases/common';
import { latin, useMoney } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  monthOk,
  PAY,
  SCHEME,
  schemesOf,
  useSave,
  type PayDetail,
  type Salary,
  type Scheme,
} from './data';
import { tr } from '../../lib/i18n';

interface Props {
  id: string;
  onClose: () => void;
  onSaved: () => void;
}
const trim = (v: string | undefined) => (v && Number(v) ? v : '');

export function SalaryDialog({ id, last, onClose, onSaved }: Props & { last?: Salary }) {
  const { currency, money } = useMoney();
  const { busy, error, save } = useSave();
  const [f, setF] = useState({
    basic: trim(last?.basic),
    housing: trim(last?.housing),
    transport: trim(last?.transport),
    other: trim(last?.other),
  });
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const ok = (v: string) => !v || exact(v, currency);
  const fine = Object.values(f).every(ok);
  const valid = fine && positive(f.basic) && Boolean(from);
  const field = (key: keyof typeof f, label: string) => (
    <Field
      label={`${label} (${currency})`}
      inputMode="decimal"
      dir="ltr"
      value={f[key]}
      error={ok(f[key]) ? null : tr('مبلغ غير صحيح')}
      onChange={(e) => setF((v) => ({ ...v, [key]: latin(e.target.value) }))}
    />
  );
  return (
    <Dialog
      title={last ? tr('تعديل الراتب') : tr('تحديد الراتب')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(async () => {
              await api(`${PAY}/${id}/salaries`, {
                method: 'POST',
                body: {
                  effectiveFrom: from,
                  basic: f.basic,
                  housing: f.housing || '0',
                  transport: f.transport || '0',
                  other: f.other || '0',
                },
              });
              onSaved();
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        {field('basic', tr('الراتب الأساسي'))}
        {field('housing', tr('بدل السكن'))}
        {field('transport', tr('بدل النقل'))}
        {field('other', tr('بدلات أخرى'))}
        <Field
          label={tr('يسري من')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
      </div>
      <p className="t-muted">
        {tr('الأجر الشهري:')}{' '}
        <b className="t-num">
          {fine ? money(add('0', ...Object.values(f).map((v) => v || '0'))) : '—'}
        </b>
        {tr('. يُحسب كل شهر بالراتب الساري في آخره، والأشهر المرحّلة لا تتغير.')}
      </p>
    </Dialog>
  );
}

export function PayDetailsDialog({ id, pay, onClose, onSaved }: Props & { pay: PayDetail['pay'] }) {
  const { access } = useSession();
  const { currency } = useMoney();
  const country = access.company.countryCode;
  const { busy, error, save } = useSave();
  const [f, setF] = useState({
    insuranceScheme: (pay?.insuranceScheme ?? '') as Scheme | '',
    insuredWage: pay?.insuredWage ?? '',
    raisedTaxExemption: pay?.raisedTaxExemption ?? false,
    payMethod: pay?.payMethod ?? ('bank' as const),
    bankName: pay?.bankName ?? '',
    iban: pay?.iban ?? '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const iban = latin(f.iban).toUpperCase();
  const ibanOk = !iban || /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban);
  const wageOk = !f.insuredWage || (positive(f.insuredWage) && exact(f.insuredWage, currency));
  const insured = f.insuranceScheme && f.insuranceScheme !== 'none';
  return (
    <Dialog
      title={tr('التأمينات وطريقة الدفع')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !f.insuranceScheme || !ibanOk || !wageOk}
          onSave={() =>
            void save(async () => {
              await api(`${PAY}/${id}`, {
                method: 'PUT',
                body: {
                  insuranceScheme: f.insuranceScheme,
                  insuredWage: (insured && f.insuredWage) || null,
                  raisedTaxExemption: f.raisedTaxExemption,
                  payMethod: f.payMethod,
                  bankName: f.bankName.trim() || null,
                  iban: iban || null,
                },
              });
              onSaved();
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <SelectField
          label={tr('التأمينات الاجتماعية')}
          value={f.insuranceScheme}
          onChange={(e) => set({ insuranceScheme: e.target.value as Scheme })}
        >
          <option value="">{tr('اختر')}</option>
          {schemesOf(country).map((s) => (
            <option key={s} value={s}>
              {tr(SCHEME[s])}
            </option>
          ))}
        </SelectField>
        {insured ? (
          <Field
            label={tr('الأجر المسجل في التأمينات ({currency})', { currency })}
            inputMode="decimal"
            dir="ltr"
            value={f.insuredWage}
            hint={
              country === 'EG'
                ? tr('فارغ: إجمالي الأجر، بين الحدين الأدنى والأقصى.')
                : tr('فارغ: الأساسي مع بدل السكن.')
            }
            error={wageOk ? null : tr('مبلغ غير صحيح')}
            onChange={(e) => set({ insuredWage: latin(e.target.value) })}
          />
        ) : null}
        <SelectField
          label={tr('طريقة الدفع')}
          value={f.payMethod}
          onChange={(e) => set({ payMethod: e.target.value as 'bank' | 'cash' })}
        >
          <option value="bank">{tr('تحويل بنكي')}</option>
          <option value="cash">{tr('نقدًا')}</option>
        </SelectField>
        {f.payMethod === 'bank' ? (
          <>
            <Field
              label={tr('البنك')}
              maxLength={100}
              value={f.bankName}
              onChange={(e) => set({ bankName: e.target.value })}
            />
            <Field
              label={tr('رقم الآيبان')}
              dir="ltr"
              maxLength={42}
              value={f.iban}
              error={ibanOk ? null : tr('يبدأ بحرفي الدولة ثم الأرقام')}
              onChange={(e) => set({ iban: e.target.value })}
            />
          </>
        ) : null}
      </div>
      {country === 'EG' ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={f.raisedTaxExemption}
            onChange={(e) => set({ raisedTaxExemption: e.target.checked })}
          />
          {tr('إعفاء شخصي أعلى (ذو إعاقة أو يعول ذا إعاقة)')}
        </label>
      ) : null}
    </Dialog>
  );
}

export function LoanDialog({ id, onClose, onSaved }: Props) {
  const { currency } = useMoney();
  const accounts = useLoad(loadAccounts);
  const { busy, error, save } = useSave();
  const [f, setF] = useState({
    date: today(),
    amount: '',
    installment: '',
    startMonth: today().slice(0, 7),
    accountId: '',
    memo: '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const ok = (v: string) => positive(v) && exact(v, currency);
  const installmentOk =
    !f.installment ||
    (ok(f.installment) && (!ok(f.amount) || compare(f.installment, f.amount) <= 0));
  const valid =
    ok(f.amount) &&
    ok(f.installment) &&
    installmentOk &&
    Boolean(f.date && f.accountId) &&
    monthOk(f.startMonth);
  return (
    <Dialog
      title={tr('سلفة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('صرف السلفة')}
          disabled={busy || !valid}
          onSave={() =>
            void save(async () => {
              await api(`${PAY}/${id}/loans`, {
                method: 'POST',
                body: { ...f, memo: f.memo.trim() || null },
              });
              onSaved();
            })
          }
        />
      }
    >
      {(error ?? accounts.error) ? <Alert tone="bad" title={(error ?? accounts.error)!} /> : null}
      <div style={grid}>
        <Field
          label={tr('المبلغ ({currency})', { currency })}
          inputMode="decimal"
          dir="ltr"
          value={f.amount}
          error={!f.amount || ok(f.amount) ? null : tr('مبلغ غير صحيح')}
          onChange={(e) => set({ amount: latin(e.target.value) })}
        />
        <Field
          label={tr('القسط الشهري ({currency})', { currency })}
          inputMode="decimal"
          dir="ltr"
          value={f.installment}
          error={installmentOk ? null : tr('أكبر من صفر ولا يزيد على المبلغ')}
          onChange={(e) => set({ installment: latin(e.target.value) })}
        />
        <Field
          label={tr('تاريخ الصرف')}
          type="date"
          value={f.date}
          onChange={(e) => set({ date: e.target.value })}
        />
        <Field
          label={tr('أول شهر للخصم')}
          type="month"
          value={f.startMonth}
          onChange={(e) => set({ startMonth: e.target.value })}
        />
        <SelectField
          label={tr('من حساب')}
          value={f.accountId}
          onChange={(e) => set({ accountId: e.target.value })}
        >
          <AccountOptions accounts={accounts.data ?? []} types={['asset']} />
        </SelectField>
        <Field
          label={tr('ملاحظة')}
          maxLength={300}
          value={f.memo}
          onChange={(e) => set({ memo: e.target.value })}
        />
      </div>
    </Dialog>
  );
}

/** The employee pays some of an advance back into a cash or bank account. */
export function RepayDialog({
  loanId,
  left,
  onClose,
  onSaved,
}: {
  loanId: string;
  left: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currency, money } = useMoney();
  const accounts = useLoad(loadAccounts);
  const { busy, error, save } = useSave();
  const [f, setF] = useState({ date: today(), amount: '', accountId: '', memo: '' });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const amountOk =
    !f.amount || (positive(f.amount) && exact(f.amount, currency) && compare(f.amount, left) <= 0);
  const valid = Boolean(f.amount && amountOk && f.date && f.accountId);
  return (
    <Dialog
      title={tr('سداد سلفة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تسجيل السداد')}
          disabled={busy || !valid}
          onSave={() =>
            void save(async () => {
              await api(`/v1/payroll/loans/${loanId}/repayments`, {
                method: 'POST',
                body: { ...f, memo: f.memo.trim() || null },
              });
              onSaved();
            })
          }
        />
      }
    >
      {(error ?? accounts.error) ? <Alert tone="bad" title={(error ?? accounts.error)!} /> : null}
      <p className="t-muted">{tr('متبقي {amount}', { amount: money(left) })}</p>
      <div style={grid}>
        <Field
          label={tr('المبلغ ({currency})', { currency })}
          inputMode="decimal"
          dir="ltr"
          value={f.amount}
          error={amountOk ? null : tr('أكبر من صفر ولا يزيد على المتبقي')}
          onChange={(e) => set({ amount: latin(e.target.value) })}
        />
        <Field
          label={tr('تاريخ السداد')}
          type="date"
          value={f.date}
          onChange={(e) => set({ date: e.target.value })}
        />
        <SelectField
          label={tr('إلى حساب')}
          value={f.accountId}
          onChange={(e) => set({ accountId: e.target.value })}
        >
          <AccountOptions accounts={accounts.data ?? []} types={['asset']} />
        </SelectField>
        <Field
          label={tr('ملاحظة')}
          maxLength={300}
          value={f.memo}
          onChange={(e) => set({ memo: e.target.value })}
        />
      </div>
    </Dialog>
  );
}
