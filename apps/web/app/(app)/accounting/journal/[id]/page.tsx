'use client';

import { Attachments } from '../../../../../components/attachments/attachments';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Dialog, Field, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { messageFor } from '../../../../../lib/errors';
import { formatAmount, formatDate, formatDateTime } from '../../../../../lib/format';
import { ENTRY_STATUS, SOURCE_TYPE } from '../../../../../lib/labels';
import { isPositive, sum, today } from '../../../../../lib/ledger';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import type { Account, CostCenter, JournalEntry } from '../../../../../lib/types';
import { tr, nameOf } from '../../../../../lib/i18n';
import { autoText } from '../../../../../lib/auto-text';

export default function JournalEntryPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const [entry, setEntry] = useState<JournalEntry | null>(null);
  const [accounts, setAccounts] = useState<Map<string, Account>>(new Map());
  const [centers, setCenters] = useState<Map<string, CostCenter>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [revDate, setRevDate] = useState(today());
  const [revMemo, setRevMemo] = useState('');

  const load = useCallback(async () => {
    try {
      const [e, a, cc] = await Promise.all([
        api<JournalEntry>(`/v1/accounting/journal/${id}`),
        api<Account[]>('/v1/accounting/accounts').catch(() => [] as Account[]),
        api<CostCenter[]>('/v1/accounting/cost-centers').catch(() => [] as CostCenter[]),
      ]);
      setEntry(e);
      setAccounts(new Map(a.map((x) => [x.id, x])));
      setCenters(new Map(cc.map((x) => [x.id, x])));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function post() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status: 'posted' | 'pending_approval'; number?: string }>(
        `/v1/accounting/journal/${id}/post`,
        { method: 'POST' },
      );
      setNotice(
        r.status === 'posted'
          ? tr('رُحّل القيد برقم {number}.', { number: String(r.number) })
          : tr('أُرسل القيد للموافقة. يُرحَّل بعد اعتماده.'),
      );
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api(`/v1/accounting/journal/${id}`, { method: 'DELETE' });
      router.replace('/accounting/journal');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  async function reverse() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>(`/v1/accounting/journal/${id}/reverse`, {
        method: 'POST',
        body: { date: revDate, memo: revMemo.trim() || undefined },
      });
      router.push(`/accounting/journal/${r.id}`);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
      setReversing(false);
    }
  }

  if (!entry) return error ? <Alert tone="bad" title={error} /> : <Loading />;

  const st = ENTRY_STATUS[entry.status];
  const manual = !entry.sourceType || entry.sourceType === 'manual';
  const opening = entry.purpose === 'opening';
  const totalDebit = sum(entry.lines.map((l) => l.debitBase));
  const totalCredit = sum(entry.lines.map((l) => l.creditBase));
  const charged = entry.lines.some((l) => l.costCenterId);
  const centerName = (id: string) => {
    const c = centers.get(id);
    return c ? `${c.code} ${nameOf(c)}` : tr('مركز تكلفة');
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{entry.number ? tr('قيد {number}', { number: entry.number }) : tr('مسودة قيد')}</h1>
          <p className="t-muted">
            {formatDate(entry.date)}
            {entry.sourceType ? ` · ${tr(SOURCE_TYPE[entry.sourceType] ?? entry.sourceType)}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
          {manual && !opening && can(access, 'accounting.journal.create') ? (
            <Link
              className="t-btn t-btn-ghost"
              href={
                entry.expense
                  ? `/accounting/recurring?kind=expense&from=${entry.id}`
                  : `/accounting/recurring?kind=journal&from=${entry.id}`
              }
            >
              {tr('اجعله متكررًا')}
            </Link>
          ) : null}
          {entry.status === 'draft' && manual && can(access, 'accounting.journal.create') ? (
            <>
              {opening || entry.expense ? null : (
                <Link
                  className="t-btn t-btn-secondary"
                  href={`/accounting/journal/new?draft=${entry.id}`}
                >
                  {tr('تعديل')}
                </Link>
              )}
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={remove}
                disabled={busy}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
          {entry.status === 'draft' && can(access, 'accounting.journal.post') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={post} disabled={busy}>
              {tr('ترحيل', undefined, 'post')}
            </button>
          ) : null}
          {entry.status === 'posted' && can(access, 'accounting.journal.reverse') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => {
                if (entry.date > today()) setRevDate(entry.date);
                setReversing(true);
              }}
              disabled={busy}
            >
              {tr('عكس القيد')}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <section className="t-panel">
        {entry.memo ? <div className="t-panel-h">{autoText(entry.memo)}</div> : null}
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{tr('الحساب')}</th>
                {charged ? <th>{tr('مركز التكلفة')}</th> : null}
                <th>{tr('الوصف')}</th>
                <th className="n">{tr('مدين')}</th>
                <th className="n">{tr('دائن')}</th>
              </tr>
            </thead>
            <tbody>
              {entry.lines.map((l) => {
                const a = accounts.get(l.accountId);
                const foreign = l.currency && l.currency !== access.company.baseCurrency;
                return (
                  <tr key={l.lineNo}>
                    <td className="t-num">{l.lineNo}</td>
                    <td>
                      {a ? (
                        <>
                          <span className="t-num">{a.code}</span> {nameOf(a)}
                        </>
                      ) : (
                        l.accountId
                      )}
                    </td>
                    {charged ? <td>{l.costCenterId ? centerName(l.costCenterId) : ''}</td> : null}
                    <td>
                      {autoText(l.description)}
                      {foreign ? (
                        <span className="t-sub t-num">
                          {formatAmount(isPositive(l.debit) ? l.debit : l.credit)} {l.currency} ×{' '}
                          {l.fxRate}
                        </span>
                      ) : null}
                    </td>
                    <td className="n t-num">
                      {isPositive(l.debitBase) ? formatAmount(l.debitBase) : ''}
                    </td>
                    <td className="n t-num">
                      {isPositive(l.creditBase) ? formatAmount(l.creditBase) : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={charged ? 4 : 3}>{tr('الإجمالي')}</td>
                <td className="n t-num">{formatAmount(totalDebit)}</td>
                <td className="n t-num">{formatAmount(totalCredit)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {entry.postedAt || entry.reversalOfId ? (
          <div className="t-panel-f t-muted">
            {entry.postedAt ? (
              <span>{tr('رُحّل في {date}', { date: formatDateTime(entry.postedAt) })}</span>
            ) : null}
            {entry.reversalOfId ? (
              <Link href={`/accounting/journal/${entry.reversalOfId}`}>{tr('القيد الأصلي')}</Link>
            ) : null}
          </div>
        ) : null}
      </section>
      <Attachments
        kind="journal"
        id={entry.id}
        canWrite={can(access, 'accounting.journal.create')}
      />
      {reversing ? (
        <Dialog
          title={tr('عكس القيد')}
          onClose={() => setReversing(false)}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setReversing(false)}
              >
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={reverse}
                disabled={busy}
              >
                {tr('إنشاء القيد العكسي')}
              </button>
            </>
          }
        >
          <Field
            label={tr('تاريخ القيد العكسي')}
            type="date"
            value={revDate}
            min={entry.date}
            onChange={(e) => setRevDate(e.target.value)}
          />
          <Field
            label={tr('البيان')}
            value={revMemo}
            maxLength={500}
            onChange={(e) => setRevMemo(e.target.value)}
          />
        </Dialog>
      ) : null}
    </>
  );
}
