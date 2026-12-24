'use client';

import { useState, type ReactNode } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { PAYROLL_WORDING, SKIP_REASON } from '../../lib/messages/hr';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import type { Branch } from '../assets/types';
import { DialogButtons, errorText, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { tr } from '../../lib/i18n';

export const EMPLOYEES = '/v1/hr/employees';
export const PAY = '/v1/payroll/employees';
export const RUNS = '/v1/payroll/runs';

export type LeaveType = 'annual' | 'sick' | 'maternity' | 'other_paid' | 'unpaid';
export type EndReason =
  | 'resignation'
  | 'employer'
  | 'contract_end'
  | 'force_majeure'
  | 'for_cause'
  | 'retirement'
  | 'death';
export type Scheme = 'none' | 'sa_old' | 'sa_new' | 'sa_expat' | 'eg';

export interface EmployeeRow {
  id: string;
  code: string;
  nameAr: string;
  jobTitle: string | null;
  department: string | null;
  branchId: string;
  phone: string | null;
  hireDate: string;
  endDate: string | null;
  leaveBalance: string;
  onLeave: boolean;
}
export interface Leave {
  id: string;
  type: LeaveType;
  startDate: string;
  endDate: string;
  days: string;
  payPercent: number | null;
  notes: string | null;
}
export interface Employee {
  id: string;
  branchId: string;
  costCenterId: string | null;
  code: string;
  nameAr: string;
  nameEn: string | null;
  nationalId: string | null;
  nationality: string | null;
  birthDate: string | null;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  department: string | null;
  hireDate: string;
  contractType: 'open' | 'fixed';
  contractEnd: string | null;
  endDate: string | null;
  endReason: EndReason | null;
  annualLeaveDays: number | null;
  openingLeaveDays: string;
  openingLeaveDate: string | null;
  notes: string | null;
  leaveBalance: string;
  leaves: Leave[];
}
export interface PayRow {
  id: string;
  code: string;
  nameAr: string;
  branchId: string;
  department: string | null;
  endDate: string | null;
  settlementId: string | null;
  wage: string | null;
  insuranceScheme: Scheme | null;
  payMethod: 'bank' | 'cash' | null;
  hasIban: boolean;
  owes: string;
}
export interface Salary {
  id: string;
  effectiveFrom: string;
  basic: string;
  housing: string;
  transport: string;
  other: string;
}
export interface Loan {
  id: string;
  date: string;
  amount: string;
  installment: string;
  startMonth: string;
  memo: string | null;
  left: string;
  reversed: boolean;
  repayments?: { id: string; date: string; amount: string; reversed: boolean }[];
}
export type RunStatus = 'draft' | 'pending_approval' | 'posted' | 'reversed';
export type RunKind = 'monthly' | 'settlement';
export interface PayDetail {
  code: string;
  nameAr: string;
  jobTitle: string | null;
  hireDate: string;
  endDate: string | null;
  pay: {
    insuranceScheme: Scheme;
    insuredWage: string | null;
    raisedTaxExemption: boolean;
    payMethod: 'bank' | 'cash';
    bankName: string | null;
    iban: string | null;
  } | null;
  salaries: Salary[];
  loans: Loan[];
  slips: {
    id: string;
    runId: string;
    month: string;
    gross: string;
    deductions: string;
    net: string;
    status: RunStatus;
    kind: RunKind;
    number: string | null;
    paid: boolean;
  }[];
}
export interface RunRow {
  id: string;
  number: string | null;
  kind: RunKind;
  month: string;
  branchId: string;
  status: RunStatus;
  employee: string | null;
  people: number;
  net: string;
  cost: string;
  unpaid: string;
}
export interface SlipItem {
  side: 'earning' | 'deduction' | 'employer';
  kind: string;
  quantity: string | null;
  amount: string;
}
export interface Slip {
  id: string;
  employeeId: string;
  employee: {
    code: string;
    nameAr: string;
    nationalId: string | null;
    jobTitle: string | null;
    department: string | null;
    hireDate: string;
    endDate: string | null;
    endReason: EndReason | null;
    pay: { payMethod: 'bank' | 'cash'; bankName: string | null; iban: string | null } | null;
  };
  absenceDays: string;
  overtimeHours: string;
  nightHours: string;
  bonus: string;
  penalty: string;
  note: string | null;
  insuranceDue: boolean | null;
  endOfService: string | null;
  leaveDays: string | null;
  gross: string;
  deductions: string;
  net: string;
  employerCost: string;
  warnings: string[];
  paid: boolean;
  items: SlipItem[];
}
export interface Run {
  id: string;
  number: string | null;
  kind: RunKind;
  month: string;
  date: string;
  branchId: string;
  status: RunStatus;
  journalEntryId: string | null;
  reversalReason: string | null;
  provision?: string;
  provisionEnabled?: boolean;
  payments: { id: string; date: string; accountId: string; amount: string; reversed: boolean }[];
  slips: Slip[];
}
export interface PayrollAccounts {
  salaryExpenseId: string | null;
  insuranceExpenseId: string | null;
  endOfServiceExpenseId: string | null;
  salariesPayableId: string | null;
  insurancePayableId: string | null;
  taxPayableId: string | null;
  advancesId: string | null;
}
export type PayrollSettings = PayrollAccounts & {
  saved: boolean;
  country: 'SA' | 'EG';
  eosProvision?: boolean;
  eosProvisionAccountId?: string | null;
};

export const LEAVE_TYPE: Record<LeaveType, string> = {
  annual: 'سنوية',
  sick: 'مرضية',
  maternity: 'وضع',
  other_paid: 'أخرى بأجر',
  unpaid: 'بدون أجر',
};
export const END_REASON: Record<EndReason, string> = {
  resignation: 'استقالة',
  employer: 'إنهاء من الشركة',
  contract_end: 'انتهاء العقد',
  force_majeure: 'قوة قاهرة',
  for_cause: 'فصل لمخالفة جسيمة',
  retirement: 'تقاعد',
  death: 'وفاة',
};
export const SCHEME: Record<Scheme, string> = {
  none: 'غير مشترك',
  sa_old: 'سعودي، مشترك قبل 3 يوليو 2024',
  sa_new: 'سعودي، أول اشتراك من 3 يوليو 2024',
  sa_expat: 'غير سعودي (أخطار مهنية)',
  eg: 'التأمينات الاجتماعية المصرية',
};
export const schemesOf = (country: string): Scheme[] =>
  country === 'EG' ? ['eg', 'none'] : ['sa_old', 'sa_new', 'sa_expat', 'none'];

export const ITEM: Record<string, string> = {
  basic: 'الراتب الأساسي',
  housing: 'بدل سكن',
  transport: 'بدل نقل',
  other: 'بدلات أخرى',
  overtime: 'ساعات إضافية',
  overtime_night: 'ساعات إضافية ليلية',
  bonus: 'مكافأة',
  leave_cash: 'بدل إجازات مستحقة',
  end_of_service: 'مكافأة نهاية الخدمة',
  absence: 'غياب',
  leave_unpaid: 'إجازات تخفّض الأجر',
  insurance: 'تأمينات (حصة الموظف)',
  tax: 'ضريبة المرتبات',
  martyrs_fund: 'صندوق أسر الشهداء',
  penalty: 'جزاءات',
  loan: 'قسط سلفة',
  insurance_employer: 'تأمينات (حصة الشركة)',
};
/** What the quantity of an item counts. */
export const UNIT: Record<string, string> = {
  overtime: 'ساعة',
  overtime_night: 'ساعة',
  leave_cash: 'يوم',
  absence: 'يوم',
  leave_unpaid: 'يوم',
};

export const RUN_STATUS: Record<RunStatus, { text: string; tone: string }> = {
  draft: { text: 'مسودة', tone: '' },
  pending_approval: { text: 'بانتظار الموافقة', tone: 'is-warn' },
  posted: { text: 'مرحّل', tone: 'is-ok' },
  reversed: { text: 'معكوس', tone: 'is-bad' },
};
export const runTitle = (r: { kind: RunKind; month: string }, employee?: string | null) =>
  r.kind === 'settlement'
    ? employee
      ? tr('تصفية نهائية: {name}', { name: employee })
      : tr('تصفية نهائية')
    : tr('رواتب {month}', { month: monthText(r.month) });

/** 2027-01 -> 01/2027 */
export const monthText = (m: string) => m.split('-').reverse().join('/');
export const monthOk = (m: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
export const span = (from: string, to: string) =>
  from === to
    ? formatDate(from)
    : tr('{from} إلى {to}', { from: formatDate(from), to: formatDate(to) });

/** The server's refusal in Arabic, with the month or the people it names. */
export function hrText(err: unknown): string {
  const text = errorText(err, PAYROLL_WORDING);
  if (!(err instanceof ApiError)) return text;
  const { month, employee, skipped } = err.details;
  return [
    text,
    typeof month === 'string' ? tr('الشهر: {month}.', { month: monthText(month) }) : '',
    typeof employee === 'string' ? tr('الموظف: {name}.', { name: employee }) : '',
    Array.isArray(skipped) ? skippedText(skipped as Skipped[]) : '',
  ]
    .filter(Boolean)
    .join(' ');
}
export interface Skipped {
  code: string;
  reason: string;
}
export const skippedText = (list: Skipped[]) =>
  list.map((s) => `${s.code}: ${tr(SKIP_REASON[s.reason] ?? s.reason)}.`).join(' ');

/** One write at a time, with its error. True when it went through. */
export function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(fn: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(hrText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

/** Empty when the user may not list branches: names are then left out. */
export function useBranches() {
  const { data } = useLoad(() => api<Branch[]>('/v1/branches').catch(() => [] as Branch[]));
  const branches = (data ?? []).filter((b) => b.isActive);
  return { branches, branchName: (id: string) => data?.find((b) => b.id === id)?.nameAr ?? '' };
}

/** Whether the user holds a permission of an app the company has. */
export function useMay() {
  const { access } = useSession();
  return (permission: string) =>
    access.modules.includes(permission.split('.')[0]!) && can(access, permission);
}

/** Asks why, then posts the opposite entry. */
export function ReasonDialog({
  title,
  path,
  onClose,
  onDone,
  children,
}: {
  title: string;
  path: string;
  onClose: () => void;
  onDone: () => void;
  children: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const { busy, error, save } = useSave();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim()}
          label={tr('تأكيد العكس')}
          onSave={() =>
            void save(async () => {
              await api(path, { method: 'POST', body: { reason: reason.trim() } });
              onDone();
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{children}</p>
      <Field
        label={tr('سبب العكس')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}

export function Facts({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <dl className="t-panel-b t-facts">
      {facts.map(([label, value]) =>
        value ? (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}
