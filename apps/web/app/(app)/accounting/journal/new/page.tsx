'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { messageFor } from '../../../../../lib/errors';
import { formatAmount } from '../../../../../lib/format';
import { balanceOf, isPositive, isValidAmount, today } from '../../../../../lib/ledger';
import { useSession } from '../../../../../lib/session';
import type { Account, CostCenter, JournalEntry } from '../../../../../lib/types';
import { tr, nameOf } from '../../../../../lib/i18n';

interface DraftLine {
  key: number;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  costCenterId: string;
}

let nextKey = 1;
const blank = (): DraftLine => ({
  key: nextKey++,
  accountId: '',
  debit: '',
  credit: '',
  description: '',
  costCenterId: '',
});

function Editor() {
  const router = useRouter();
  const { access } = useSession();
  const draftId = useSearchParams().get('draft');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [centers, setCenters] = useState<CostCenter[]>([]);
  const [date, setDate] = useState(today());
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<DraftLine[]>(() => [blank(), blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(!draftId);

  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const [list, cc] = await Promise.all([
          api<Account[]>('/v1/accounting/accounts'),
          // Extra: the entry can be written without them, and keeps the ones it has.
          api<CostCenter[]>('/v1/accounting/cost-centers').catch(() => [] as CostCenter[]),
        ]);
        if (stop) return;
        setCenters(cc);
        setAccounts(list.filter((a) => a.isPostable && a.isActive && !a.controlKind));
        if (draftId) {
          const e = await api<JournalEntry>(`/v1/accounting/journal/${draftId}`);
          if (stop) return;
          setDate(e.date);
          setMemo(e.memo ?? '');
          setLines(
            e.lines.map((l) => ({
              key: nextKey++,
              accountId: l.accountId,
              debit: isPositive(l.debit) ? l.debit : '',
              credit: isPositive(l.credit) ? l.credit : '',
              description: l.description ?? '',
              costCenterId: l.costCenterId ?? '',
            })),
          );
          setReady(true);
        }
      } catch (err) {
        if (!stop) setError(messageFor(err));
      }
    })();
    return () => {
      stop = true;
    };
  }, [draftId, access.companyId]);

  const totals = useMemo(() => balanceOf(lines), [lines]);
  const complete = lines.filter((l) => l.accountId && (l.debit || l.credit));
  const valid =
    complete.length >= 2 &&
    complete.every((l) => isValidAmount(l.debit || l.credit) && !(l.debit && l.credit)) &&
    complete.every((l) => isPositive(l.debit || l.credit)) &&
    balanceOf(complete).balanced;

  function update(key: number, patch: Partial<DraftLine>) {
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (patch.debit) next.credit = '';
        if (patch.credit) next.debit = '';
        return next;
      }),
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      date,
      memo: memo.trim() || undefined,
      lines: complete.map((l) => ({
        accountId: l.accountId,
        ...(l.debit ? { debit: l.debit.trim() } : { credit: l.credit.trim() }),
        description: l.description.trim() || undefined,
        costCenterId: l.costCenterId || undefined,
      })),
    };
    try {
      if (draftId) {
        await api(`/v1/accounting/journal/${draftId}`, { method: 'PUT', body });
        router.push(`/accounting/journal/${draftId}`);
      } else {
        const r = await api<{ id: string }>('/v1/accounting/journal', { method: 'POST', body });
        router.push(`/accounting/journal/${r.id}`);
      }
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  if (!ready || !accounts) return error ? <Alert tone="bad" title={error} /> : <Loading />;

  return (
    <form onSubmit={submit}>
      <div className="t-ph">
        <h1>{draftId ? tr('تعديل مسودة') : tr('قيد جديد')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          style={{ display: 'grid', gap: 12, gridTemplateColumns: '180px 1fr' }}
        >
          <div className="t-field">
            <label className="t-label" htmlFor="jd">
              {tr('التاريخ')}
            </label>
            <input
              id="jd"
              type="date"
              className="t-input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </div>
          <div className="t-field">
            <label className="t-label" htmlFor="jm">
              {tr('البيان')}
            </label>
            <input
              id="jm"
              className="t-input"
              value={memo}
              maxLength={500}
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th style={{ minWidth: 240 }}>{tr('الحساب')}</th>
                <th className="n" style={{ width: 150 }}>
                  {tr('مدين')}
                </th>
                <th className="n" style={{ width: 150 }}>
                  {tr('دائن')}
                </th>
                {centers.length ? <th style={{ minWidth: 180 }}>{tr('مركز التكلفة')}</th> : null}
                <th>{tr('وصف السطر')}</th>
                <th style={{ width: 48 }} />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td>
                    <select
                      className="t-select"
                      aria-label={tr('الحساب، السطر {n}', { n: i + 1 })}
                      value={l.accountId}
                      onChange={(e) => update(l.key, { accountId: e.target.value })}
                    >
                      <option value="">{tr('اختر حسابًا')}</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} {nameOf(a)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="t-input t-num"
                      inputMode="decimal"
                      dir="ltr"
                      aria-label={tr('مدين، السطر {n}', { n: i + 1 })}
                      value={l.debit}
                      onChange={(e) => update(l.key, { debit: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="t-input t-num"
                      inputMode="decimal"
                      dir="ltr"
                      aria-label={tr('دائن، السطر {n}', { n: i + 1 })}
                      value={l.credit}
                      onChange={(e) => update(l.key, { credit: e.target.value })}
                    />
                  </td>
                  {centers.length ? (
                    <td>
                      <select
                        className="t-select"
                        aria-label={tr('مركز التكلفة، السطر {n}', { n: i + 1 })}
                        value={l.costCenterId}
                        onChange={(e) => update(l.key, { costCenterId: e.target.value })}
                      >
                        <option value="">{tr('بدون')}</option>
                        {centers
                          .filter((c) => c.isActive || c.id === l.costCenterId)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.code} {nameOf(c)}
                            </option>
                          ))}
                      </select>
                    </td>
                  ) : null}
                  <td>
                    <input
                      className="t-input"
                      aria-label={tr('وصف السطر {n}', { n: i + 1 })}
                      value={l.description}
                      maxLength={300}
                      onChange={(e) => update(l.key, { description: e.target.value })}
                    />
                  </td>
                  <td>
                    {lines.length > 2 ? (
                      <button
                        type="button"
                        className="t-btn t-btn-icon t-btn-ghost"
                        aria-label={tr('حذف السطر {n}', { n: i + 1 })}
                        onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                      >
                        ×
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    onClick={() => setLines((ls) => [...ls, blank()])}
                  >
                    {tr('إضافة سطر')}
                  </button>
                </td>
                <td className="n t-num">{formatAmount(totals.debit)}</td>
                <td className="n t-num">{formatAmount(totals.credit)}</td>
                <td colSpan={centers.length ? 3 : 2}>
                  {totals.balanced ? (
                    <span className="t-badge is-ok">{tr('متوازن')}</span>
                  ) : (
                    <span className="t-badge is-bad">
                      {tr('الفرق {amount}', {
                        amount: formatAmount(totals.difference.replace('-', '')),
                      })}
                    </span>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ كمسودة')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => router.back()}
            disabled={busy}
          >
            {tr('إلغاء')}
          </button>
        </div>
      </section>
    </form>
  );
}

export default function NewJournalPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
