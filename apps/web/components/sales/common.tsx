'use client';

import { currencyDecimals } from '@trova/money';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { formatAmount } from '../../lib/format';
import { problemText, type Problem } from '../../lib/messages/e-invoicing';
import { SALES_ERRORS } from '../../lib/messages/sales';
import { useSession } from '../../lib/session';
import { Alert, Dialog } from '../ui';
import type { DocLine } from './data';
import { tr } from '../../lib/i18n';

/** Sales wording wins over the shared one (which speaks of journal entries and tills). */
export function salesMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return messageFor(err);
  const own = SALES_ERRORS[err.code];
  const text = own ? tr(own) : messageFor(err);
  const d = err.details;
  const extra = [
    ['owed', tr('المستحق على العميل')],
    ['open', tr('المتبقي')],
    ['remaining', tr('المتاح للإرجاع')],
    ['unallocated', tr('غير الموزع')],
  ]
    .filter(([k]) => typeof d[k!] === 'string')
    .map(([k, label]) => ` ${label}: ${String(d[k!])}`)
    .join('');
  const problems = Array.isArray(d.problems) ? (d.problems as Problem[]).map(problemText) : [];
  return [text + extra, ...problems].join(' ');
}

/** Arabic keyboards type Arabic digits and separators; the API takes Latin ones only. */
export function latin(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .replace(/[٬\s]/g, '');
}

export function useMoney() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  let decimals = 2;
  try {
    decimals = currencyDecimals(currency);
  } catch {
    // Unknown currency: show two decimals; the server refuses to price it anyway.
  }
  return { currency, decimals, money: (v: string) => formatAmount(v, decimals) };
}

/** Quantities keep their own decimals. */
export function qtyText(v: string): string {
  return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v;
}

/** Under a line sold by the pack, where quantities are typed in the base unit. */
export const packHint = (pack: DocLine['pack'], item: { baseUnit?: string } | undefined) =>
  pack ? (
    <span className="t-sub">
      {tr('الكمية بوحدة')} {item?.baseUnit ?? tr('الأساس')} · {pack.unit} = {pack.factor}
    </span>
  ) : null;

/** Loads once per company and key; `reload` after a change. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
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
      (err) => !stop && setError(salesMessage(err)),
    );
    return () => {
      stop = true;
    };
    // `load` is a new function each render; `key` says when it really changed.
  }, [key, access.companyId, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

/** One write at a time, with its error and success line. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  async function run(fn: () => Promise<string | void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      return true;
    } catch (err) {
      setError(salesMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, notice, run };
}

export function Messages({ error, notice }: { error?: string | null; notice?: string | null }) {
  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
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

export const STATUS: Record<string, { text: string; tone: string }> = {
  draft: { text: 'مسودة', tone: '' },
  pending_approval: { text: 'بانتظار الموافقة', tone: 'is-warn' },
  posted: { text: 'مرحّلة', tone: 'is-ok' },
  confirmed: { text: 'مؤكد', tone: 'is-ok' },
  converted: { text: 'محوّل', tone: 'is-info' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { text: status, tone: '' };
  return <span className={`t-badge ${s.tone}`}>{tr(s.text)}</span>;
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="t-seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v || 'all'}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export const fieldGrid = {
  display: 'grid',
  gap: 12,
  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
} as const;
