'use client';

import { add, compare, CURRENCY_DECIMALS } from '@trova/money';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { StatementImport } from '../../../../components/accounting/statement-import';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { toCsv } from '../../../../lib/export';
import { formatAmount, formatDate } from '../../../../lib/format';
import { nameOf, tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { autoText } from '../../../../lib/auto-text';

interface BankAccount {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  supported: boolean;
}
interface BankLine {
  id: string;
  date: string;
  description: string;
  amount: string;
}
interface BookLine {
  id: string;
  entryId: string;
  number: string;
  date: string;
  text: string;
  amount: string;
  reversed: boolean;
}
type Matched = BankLine & { journalLines: BookLine[] };
interface Workspace {
  asOf: string;
  statementDate: string | null;
  statementBalance: string | null;
  bookBalance: string;
  difference: string | null;
  bank: { count: number; total: string; lines: BankLine[] };
  book: { count: number; total: string; lines: BookLine[] };
  suggestions: { statementLineId: string; journalLineId: string }[];
  flagged: Matched[];
  matched: Matched[];
  ignored: (BankLine & { reason: string })[];
  statements: {
    id: string;
    fileName: string;
    dateFrom: string;
    dateTo: string;
    closingBalance: string;
    lines: number;
  }[];
}

const BASE = '/v1/accounting/bank-reconciliation';

export default function BankReconciliationPage() {
  const { access } = useSession();
  const post = can(access, 'accounting.journal.post');
  const base = access.company.baseCurrency;
  const decimals = CURRENCY_DECIMALS[base as keyof typeof CURRENCY_DECIMALS] ?? 2;
  const money = (v: string) => formatAmount(v, decimals);

  const [accounts, setAccounts] = useState<BankAccount[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [asOf, setAsOf] = useState('');
  const [data, setData] = useState<Workspace | null>(null);
  /** The statement line being matched by hand, and the book lines ticked for it. */
  const [picking, setPicking] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [ignoring, setIgnoring] = useState<BankLine | null>(null);
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<BankAccount[]>(`${BASE}/accounts`).then(
      (list) => {
        setAccounts(list);
        setAccountId(list.find((a) => a.supported)?.id ?? '');
      },
      (err) => setFailure(messageFor(err)),
    );
  }, [access.companyId]);

  /** Only the answer to the latest request is shown. */
  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    if (!accountId) return;
    const query = new URLSearchParams({ accountId, ...(asOf ? { asOf } : {}) });
    try {
      const next = await api<Workspace>(`${BASE}?${query}`);
      if (mine === request.current) setData(next);
    } catch (err) {
      if (mine !== request.current) return;
      setData(null);
      setFailure(messageFor(err));
    }
  }, [accountId, asOf]);

  useEffect(() => {
    setData(null);
    setFailure(null);
    setPicking(null);
    setChosen([]);
    void load();
  }, [load]);

  /** One change, then both sides again. */
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      await fn();
      setPicking(null);
      setChosen([]);
    } catch (err) {
      setFailure(messageFor(err));
    }
    await load();
    setBusy(false);
  }

  const match = (lineId: string, journalLineIds: string[]) =>
    act(() => api(`${BASE}/lines/${lineId}/match`, { method: 'POST', body: { journalLineIds } }));

  const bookById = new Map(data?.book.lines.map((l) => [l.id, l]));
  const suggested = new Map(data?.suggestions.map((s) => [s.statementLineId, s.journalLineId]));
  const picked = data?.bank.lines.find((l) => l.id === picking);
  const chosenTotal = add('0', ...chosen.map((id) => bookById.get(id)?.amount ?? '0'));
  const fits = !!picked && chosen.length > 0 && compare(chosenTotal, picked.amount) === 0;

  function download() {
    if (!data) return;
    const csv = toCsv(
      [tr('الجهة'), tr('التاريخ'), tr('رقم القيد'), tr('البيان'), tr('المبلغ')],
      [
        [tr('رصيد كشف البنك'), data.statementDate, null, null, data.statementBalance],
        [tr('الرصيد في الدفاتر'), data.asOf, null, null, data.bookBalance],
        [tr('الفرق'), null, null, null, data.difference],
        ...data.bank.lines.map((l) => [
          tr('في البنك وليس مطابَقًا'),
          l.date,
          null,
          l.description,
          l.amount,
        ]),
        ...data.book.lines.map((l) => [
          tr('في الدفاتر وليس مطابَقًا'),
          l.date,
          l.number,
          autoText(l.text),
          l.amount,
        ]),
        ...data.ignored.map((l) => [
          tr('متجاهَل: {reason}', { reason: l.reason }),
          l.date,
          null,
          l.description,
          l.amount,
        ]),
      ],
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `bank-reconciliation-${data.asOf}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function submitIgnore(e: FormEvent) {
    e.preventDefault();
    const id = ignoring!.id;
    setIgnoring(null);
    void act(() => api(`${BASE}/lines/${id}/ignore`, { method: 'POST', body: { reason } }));
  }

  const entryLink = (l: BookLine) => (
    <>
      <Link href={`/accounting/journal/${l.entryId}`}>{l.number}</Link>
      {l.reversed ? <span className="t-muted"> {tr('(معكوس)')}</span> : null}
    </>
  );

  const matchedTable = (title: string, rows: Matched[], warn?: string) => (
    <section className="t-panel" style={{ marginBottom: 16 }}>
      <div className="t-panel-h">
        <b>{title}</b>
      </div>
      {warn ? <Alert tone="warn" title={warn} /> : null}
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>{tr('التاريخ')}</th>
              <th>{tr('البيان')}</th>
              <th>{tr('المبلغ')}</th>
              <th>{tr('القيود')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="t-num">{formatDate(m.date)}</td>
                <td>{autoText(m.description)}</td>
                <td className="t-num">{money(m.amount)}</td>
                <td>
                  {m.journalLines.map((l) => (
                    <div key={l.id}>
                      {entryLink(l)} · {money(l.amount)}
                    </div>
                  ))}
                </td>
                <td>
                  {post ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void act(() => api(`${BASE}/lines/${m.id}/match`, { method: 'DELETE' }))
                      }
                    >
                      {tr('فك المطابقة')}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  const stat = (label: string, value: string | null, note?: string) => (
    <div className="t-panel" style={{ padding: 14 }}>
      <div className="t-muted">{label}</div>
      <b className="t-num">{value === null ? '—' : money(value)}</b>
      {note ? <div className="t-muted">{note}</div> : null}
    </div>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('تسوية البنك')}</h1>
          <p className="t-muted">
            {tr('طابق حركات كشف البنك مع القيود المرحّلة. المطابقة لا تغيّر أي قيد.')}
          </p>
        </div>
        {data ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-secondary" onClick={download}>
              {tr('تنزيل CSV')}
            </button>
          </div>
        ) : null}
      </div>
      {failure ? <Alert tone="bad" title={failure} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}

      {!accounts ? (
        failure ? null : (
          <Loading />
        )
      ) : accounts.length === 0 ? (
        <Empty title={tr('لا توجد حسابات صندوق أو بنك')} icon="info" />
      ) : (
        <section className="t-panel" style={{ marginBottom: 16 }}>
          <div className="t-panel-b">
            <SelectField
              label={tr('حساب البنك')}
              value={accountId}
              onChange={(e) => {
                setFailure(null);
                setNotice(null);
                setAccountId(e.target.value);
              }}
            >
              <option value="">{tr('اختر حسابًا')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id} disabled={!a.supported}>
                  {a.code} {nameOf(a)}
                  {a.supported ? '' : ` ${tr('(بعملة أجنبية، غير متاح بعد)')}`}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('حتى تاريخ')}
              type="date"
              value={asOf}
              hint={tr('فارغ: تاريخ آخر كشف')}
              onChange={(e) => setAsOf(e.target.value)}
            />
          </div>
        </section>
      )}

      {post && accountId ? (
        <StatementImport
          key={accountId}
          accountId={accountId}
          onDone={(r) => {
            setFailure(null);
            setNotice(
              tr('أُضيف {added} سطرًا، وتُرك {skipped} مستورَدًا من قبل.', {
                added: r.added,
                skipped: r.skipped,
              }),
            );
            void load();
          }}
        />
      ) : null}

      {accountId && !data && !failure ? <Loading /> : null}
      {data ? (
        <>
          <div
            style={{
              display: 'grid',
              gap: 12,
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
              marginBottom: 16,
            }}
          >
            {stat(
              tr('رصيد كشف البنك'),
              data.statementBalance,
              data.statementDate ? formatDate(data.statementDate) : tr('لم يُستورد كشف بعد'),
            )}
            {stat(tr('الرصيد في الدفاتر'), data.bookBalance, formatDate(data.asOf))}
            {stat(tr('الفرق'), data.difference)}
          </div>
          {data.statementDate && data.statementDate !== data.asOf ? (
            <Alert
              tone="warn"
              title={tr('آخر كشف بتاريخ غير تاريخ التسوية، لذلك لا يُحسب الفرق.')}
            />
          ) : null}

          {data.flagged.length > 0
            ? matchedTable(
                tr('مطابقات تحتاج مراجعة'),
                data.flagged,
                tr('عُكس قيد مطابَق. فُكّ المطابقة، أو طابق القيد العكسي مع سطره في الكشف.'),
              )
            : null}

          <section className="t-panel" style={{ marginBottom: 16 }}>
            <div className="t-panel-h">
              <b>{tr('في البنك وليس مطابَقًا')}</b>
              <span className="t-muted">
                {tr('{count} سطرًا · المجموع {total}', {
                  count: data.bank.count,
                  total: money(data.bank.total),
                })}
              </span>
            </div>
            {data.bank.count > data.bank.lines.length ? (
              <Alert
                tone="info"
                title={tr('تظهر أقدم {n} سطرًا فقط.', { n: data.bank.lines.length })}
              />
            ) : null}
            {data.bank.lines.length === 0 ? (
              <Empty title={tr('لا توجد سطور غير مطابَقة')} icon="info" />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('التاريخ')}</th>
                      <th>{tr('البيان')}</th>
                      <th>{tr('المبلغ')}</th>
                      <th>{tr('الاقتراح')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.bank.lines.map((l) => {
                      const hint = bookById.get(suggested.get(l.id) ?? '');
                      return (
                        <tr key={l.id} aria-selected={picking === l.id}>
                          <td className="t-num">{formatDate(l.date)}</td>
                          <td>{l.description}</td>
                          <td className="t-num">{money(l.amount)}</td>
                          <td>
                            {hint ? (
                              <>
                                {entryLink(hint)} · {formatDate(hint.date)}{' '}
                                {post ? (
                                  <button
                                    type="button"
                                    className="t-btn t-btn-secondary t-btn-sm"
                                    disabled={busy}
                                    onClick={() => void match(l.id, [hint.id])}
                                  >
                                    {tr('تأكيد')}
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            {post ? (
                              <div className="t-row">
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  onClick={() => {
                                    setPicking(picking === l.id ? null : l.id);
                                    setChosen([]);
                                  }}
                                >
                                  {picking === l.id ? tr('إلغاء') : tr('مطابقة يدوية')}
                                </button>
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  onClick={() => {
                                    setReason('');
                                    setIgnoring(l);
                                  }}
                                >
                                  {tr('تجاهل')}
                                </button>
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="t-panel" style={{ marginBottom: 16 }}>
            <div className="t-panel-h">
              <b>{tr('في الدفاتر وليس مطابَقًا')}</b>
              <span className="t-muted">
                {tr('{count} سطرًا · المجموع {total}', {
                  count: data.book.count,
                  total: money(data.book.total),
                })}
              </span>
            </div>
            {data.book.count > data.book.lines.length ? (
              <Alert
                tone="info"
                title={tr('تظهر أقدم {n} سطرًا فقط.', { n: data.book.lines.length })}
              />
            ) : null}
            {picked ? (
              <div className="t-panel-b t-row" style={{ flexWrap: 'wrap' }}>
                <span>
                  {tr('اختر سطور القيود لسطر {amount}. المختار: {total}', {
                    amount: money(picked.amount),
                    total: money(chosenTotal),
                  })}
                </span>
                <button
                  type="button"
                  className="t-btn t-btn-primary t-btn-sm"
                  disabled={busy || !fits}
                  onClick={() => void match(picked.id, chosen)}
                >
                  {tr('مطابقة المختار')}
                </button>
              </div>
            ) : null}
            {data.book.lines.length === 0 ? (
              <Empty title={tr('لا توجد سطور غير مطابَقة')} icon="info" />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      {picked ? <th /> : null}
                      <th>{tr('التاريخ')}</th>
                      <th>{tr('رقم القيد')}</th>
                      <th>{tr('البيان')}</th>
                      <th>{tr('المبلغ')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.book.lines.map((l) => (
                      <tr key={l.id}>
                        {picked ? (
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`${l.number} ${money(l.amount)}`}
                              checked={chosen.includes(l.id)}
                              onChange={(e) =>
                                setChosen(
                                  e.target.checked
                                    ? [...chosen, l.id]
                                    : chosen.filter((id) => id !== l.id),
                                )
                              }
                            />
                          </td>
                        ) : null}
                        <td className="t-num">{formatDate(l.date)}</td>
                        <td>{entryLink(l)}</td>
                        <td>{autoText(l.text)}</td>
                        <td className="t-num">{money(l.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data.matched.length > 0 ? matchedTable(tr('المطابَق'), data.matched) : null}

          {data.ignored.length > 0 ? (
            <section className="t-panel" style={{ marginBottom: 16 }}>
              <div className="t-panel-h">
                <b>{tr('المتجاهَل')}</b>
              </div>
              <div className="t-tablewrap">
                <table className="t-table">
                  <tbody>
                    {data.ignored.map((l) => (
                      <tr key={l.id}>
                        <td className="t-num">{formatDate(l.date)}</td>
                        <td>{l.description}</td>
                        <td className="t-num">{money(l.amount)}</td>
                        <td>{l.reason}</td>
                        <td>
                          {post ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void act(() =>
                                  api(`${BASE}/lines/${l.id}/ignore`, { method: 'DELETE' }),
                                )
                              }
                            >
                              {tr('إرجاع')}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {data.statements.length > 0 ? (
            <section className="t-panel">
              <div className="t-panel-h">
                <b>{tr('الكشوف المستوردة')}</b>
              </div>
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('الملف')}</th>
                      <th>{tr('من')}</th>
                      <th>{tr('إلى')}</th>
                      <th>{tr('السطور')}</th>
                      <th>{tr('رصيد نهاية الكشف')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.statements.map((s) => (
                      <tr key={s.id}>
                        <td>{s.fileName}</td>
                        <td className="t-num">{formatDate(s.dateFrom)}</td>
                        <td className="t-num">{formatDate(s.dateTo)}</td>
                        <td className="t-num">{s.lines}</td>
                        <td className="t-num">{money(s.closingBalance)}</td>
                        <td>
                          {post ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void act(() =>
                                  api(`${BASE}/statements/${s.id}`, { method: 'DELETE' }),
                                )
                              }
                            >
                              {tr('حذف')}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {ignoring ? (
        <Dialog
          title={tr('تجاهل السطر')}
          onClose={() => setIgnoring(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setIgnoring(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="bank-ignore"
                className="t-btn t-btn-primary"
                disabled={!reason.trim()}
              >
                {tr('تجاهل')}
              </button>
            </>
          }
        >
          <form id="bank-ignore" onSubmit={submitIgnore}>
            <p>
              {ignoring.description} · {money(ignoring.amount)}
            </p>
            <Field
              label={tr('سبب التجاهل')}
              required
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
