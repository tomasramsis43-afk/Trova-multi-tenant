'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { compare, currencyDecimals, roundToCurrency } from '@trova/money';
import { Alert, Dialog, Loading } from '../ui';
import { ApiError, api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { formatAmount } from '../../lib/format';
import { PURCHASES_ERRORS } from '../../lib/messages/purchases';
import { useSession } from '../../lib/session';
import type { Account } from '../../lib/types';
import { qtyText } from '../sales/common';
import type { Pack } from './types';
import { tr } from '../../lib/i18n';

/** This module's own wording wins over the shared one for the same code. */
export function errorText(err: unknown, own: Record<string, string> = PURCHASES_ERRORS): string {
  const text = err instanceof ApiError ? own[err.code] : undefined;
  return text ? tr(text) : messageFor(err);
}

/** Loads once per company and per `key`; `reload` runs it again. */
export function useLoad<T>(load: () => Promise<T>, key = '', own?: Record<string, string>) {
  const { access } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let stop = false;
    load().then(
      (d) => {
        if (stop) return;
        setData(d);
        setError(null);
      },
      (err) => {
        if (!stop) setError(errorText(err, own));
      },
    );
    return () => {
      stop = true;
    };
    // `key` stands for everything `load` reads.
  }, [key, tick, access.companyId]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

/** Loading or failure of a first load, with a way to try again. */
export function Pending({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return <Loading />;
  return (
    <>
      <Alert tone="bad" title={error} />
      <button type="button" className="t-btn t-btn-secondary" onClick={retry}>
        {tr('إعادة المحاولة')}
      </button>
    </>
  );
}

export function ConfirmDialog({
  title,
  confirm,
  danger,
  busy,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirm: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className={`t-btn ${danger ? 't-btn-danger' : 't-btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirm}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>{children}</p>
    </Dialog>
  );
}

export function DialogButtons({
  onClose,
  onSave,
  disabled,
  label = tr('حفظ'),
}: {
  onClose: () => void;
  onSave: () => void;
  disabled: boolean;
  label?: string;
}) {
  return (
    <>
      <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
        {tr('إلغاء')}
      </button>
      <button type="button" className="t-btn t-btn-primary" onClick={onSave} disabled={disabled}>
        {label}
      </button>
    </>
  );
}

export const grid = {
  display: 'grid',
  gap: 12,
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
} as const;

export const isQty = (v: string) => /^\d{1,12}(\.\d{1,4})?$/.test(v);
export const isPrice = (v: string) => /^\d{1,12}(\.\d{1,6})?$/.test(v);
export const isDecimal = (v: string) => /^\d{1,14}(\.\d{1,6})?$/.test(v);
export const positive = (v: string) => isDecimal(v) && compare(v, '0') > 0;
/** No more decimals than the currency has, as the server requires of money received or paid. */
export const exact = (v: string, currency: string) =>
  isDecimal(v) && compare(v, roundToCurrency(v, currency)) === 0;

export function money(value: string, currency: string): string {
  return formatAmount(value, currencyDecimals(currency));
}

/** "= 24 pc" under a quantity written by the pack. */
export const inBase = (qty: string, baseUnit: string | undefined) =>
  `= ${qtyText(qty)} ${baseUnit ?? ''}`.trim();

/** A quantity cell: the pack as it was typed, with the base quantity under it. */
export function PackQty({
  qty,
  pack,
  baseUnit,
}: {
  qty: string;
  pack: Pack | null | undefined;
  baseUnit: string | undefined;
}) {
  if (!pack) return <>{qty}</>;
  return (
    <>
      {qtyText(pack.qty)} {pack.unit}
      <span className="t-sub">{inBase(qty, baseUnit)}</span>
    </>
  );
}

export const DOC_STATUS: Record<string, { text: string; tone: string }> = {
  draft: { text: 'مسودة', tone: '' },
  pending_approval: { text: 'بانتظار الموافقة', tone: 'is-warn' },
  posted: { text: 'مرحّل', tone: 'is-ok' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
};

export const ORDER_STATUS: typeof DOC_STATUS = {
  draft: { text: 'مسودة', tone: '' },
  pending_approval: { text: 'بانتظار الموافقة', tone: 'is-warn' },
  confirmed: { text: 'مؤكد', tone: 'is-ok' },
  closed: { text: 'مقفل', tone: 'is-info' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

export const RECEIPT_STATUS: typeof DOC_STATUS = {
  draft: { text: 'مسودة', tone: '' },
  posted: { text: 'مرحّل', tone: 'is-ok' },
  reversed: { text: 'معكوس', tone: 'is-warn' },
};

export function StatusBadge({
  status,
  of = DOC_STATUS,
}: {
  status: string;
  of?: typeof DOC_STATUS;
}) {
  const s = of[status] ?? { text: status, tone: '' };
  return <span className={`t-badge ${s.tone}`}>{tr(s.text)}</span>;
}

/** Accounts a person may pick: live, postable, not fed by documents. */
export async function loadAccounts(): Promise<Account[]> {
  const list = await api<Account[]>('/v1/accounting/accounts');
  return list.filter((a) => a.isPostable && a.isActive && !a.controlKind);
}

export function AccountOptions({
  accounts,
  types,
  moneyFirst,
}: {
  accounts: Account[];
  types?: string[];
  /** For «paid from» lists: the cash box and bank first, the rest under their own heading. */
  moneyFirst?: boolean;
}) {
  const shown = accounts.filter((a) => !types || types.includes(a.type));
  const options = (list: Account[]) =>
    list.map((a) => (
      <option key={a.id} value={a.id}>
        {a.code} {a.nameAr}
      </option>
    ));
  const money = moneyFirst ? shown.filter((a) => /^110[12]/.test(a.code)) : [];
  const others = shown.filter((a) => !money.includes(a));
  return (
    <>
      <option value="">{tr('اختر حسابًا')}</option>
      {money.length ? (
        <>
          <optgroup label={tr('الصندوق والبنك')}>{options(money)}</optgroup>
          {others.length ? <optgroup label={tr('حسابات أخرى')}>{options(others)}</optgroup> : null}
        </>
      ) : (
        options(others)
      )}
    </>
  );
}
