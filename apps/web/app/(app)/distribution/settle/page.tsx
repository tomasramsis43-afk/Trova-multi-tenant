'use client';

import { compare } from '@trova/money';
import { useState } from 'react';
import { DIST, useDistributionAccess, type Rep } from '../../../../components/distribution/data';
import { SettlementPaper, type Sheet } from '../../../../components/distribution/settlement-paper';
import { errorText, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';
import { typedNumber } from '../../../../lib/rep/queue';
import { useSession } from '../../../../lib/session';

interface Account {
  id: string;
  code: string;
  name: string;
}
interface StockLine {
  itemId: string;
  name: string;
  unit: string;
  lotCode: string | null;
  qty: string;
}
interface Day {
  date: string;
  planned: number;
  visited: number;
  salesCount: number;
  salesTotal: string;
  returnsTotal: string;
  collected: string;
  waiting: number;
  cashExpected: string;
  stock: StockLine[];
  accounts: Account[];
  offsetAccounts: Account[];
  history: ({ id: string } & Sheet)[];
}

const keyOf = (l: StockLine) => `${l.itemId}:${l.lotCode ?? ''}`;

export default function SettlePage() {
  const { writable } = useDistributionAccess();
  const reps = useLoad(() => api<Rep[]>(`${DIST}/reps`), '', DISTRIBUTION_ERRORS);
  const [repId, setRepId] = useState('');
  return (
    <>
      <div className="t-ph">
        <h1>{tr('التسوية اليومية')}</h1>
      </div>
      {!reps.data ? (
        <Pending error={reps.error} retry={reps.reload} />
      ) : !reps.data.length ? (
        <Empty title={tr('لا يوجد مناديب بعد')} icon="info" />
      ) : (
        <>
          <SelectField
            label={tr('المندوب')}
            value={repId}
            onChange={(e) => setRepId(e.target.value)}
          >
            <option value="">{tr('اختر')}</option>
            {reps.data.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </SelectField>
          {repId ? (
            <RepDay
              key={repId}
              repId={repId}
              repName={reps.data.find((r) => r.id === repId)?.name ?? ''}
              writable={writable}
            />
          ) : null}
        </>
      )}
    </>
  );
}

function RepDay({
  repId,
  repName,
  writable,
}: {
  repId: string;
  repName: string;
  writable: boolean;
}) {
  const { me } = useSession();
  const company = me.companies.find((c) => c.id === me.activeCompanyId);
  const [printing, setPrinting] = useState<Sheet | null>(null);
  // Empty is today.
  const [date, setDate] = useState('');
  const load = useLoad(
    () => api<Day>(`${DIST}/settlements/${repId}/day${date ? `?date=${date}` : ''}`),
    `${repId}:${date}`,
    DISTRIBUTION_ERRORS,
  );
  const [done, setDone] = useState(false);
  if (!load.data) return <Pending error={load.error} retry={load.reload} />;
  const day = load.data;
  const figures: [string, string | number][] = [
    [tr('المطلوب'), day.planned],
    [tr('تمت'), day.visited],
    [tr('فواتير البيع'), `${day.salesCount} · ${day.salesTotal}`],
    [tr('المرتجعات'), day.returnsTotal],
    [tr('المحصّل'), day.collected],
    [tr('المتوقع مع المندوب'), day.cashExpected],
  ];
  return (
    <>
      <Field
        label={tr('يوم التسوية')}
        type="date"
        value={date || day.date}
        onChange={(e) => {
          setDone(false);
          setDate(e.target.value);
        }}
      />
      {done ? <Alert tone="info" title={tr('سُجِّلت التسوية.')} /> : null}
      {day.waiting ? (
        <Alert tone="warn" title={tr('توجد عمليات من الجوال لم تُراجَع بعد في «الزيارات».')} />
      ) : null}
      <section className="t-panel t-panel-b">
        <h2>{day.date}</h2>
        <dl className="t-row" style={{ flexWrap: 'wrap', gap: 'var(--s5)' }}>
          {figures.map(([label, value]) => (
            <div key={label}>
              <dt className="t-muted">{label}</dt>
              <dd>
                <strong>{value}</strong>
              </dd>
            </div>
          ))}
        </dl>
      </section>
      {writable ? (
        <SettleForm
          // A new form after each save or reload, filled from the fresh figures.
          key={`${day.cashExpected}:${day.history[0]?.id ?? ''}`}
          repId={repId}
          day={day}
          onSaved={() => {
            setDone(true);
            load.reload();
          }}
        />
      ) : null}
      {day.history.length ? (
        <section className="t-panel t-panel-b">
          <h2>{tr('التسويات السابقة')}</h2>
          <ul className="t-list">
            {day.history.map((h) => (
              <li key={h.id} className="t-list-row">
                <strong>{h.date}</strong> · {tr('المستلم')} {h.cashReceived} {tr('من')}{' '}
                {h.cashExpected}{' '}
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => {
                    setPrinting(h);
                    // The paper is drawn before the print dialog opens.
                    setTimeout(() => window.print(), 100);
                  }}
                >
                  {tr('طباعة ورقة التسوية')}
                </button>
                {h.note ? <span className="t-muted"> · {h.note}</span> : null}
                {h.differences.map((d, i) => (
                  <span key={i} className="t-muted" style={{ display: 'block' }}>
                    {d.name} {d.lotCode ?? ''}: {tr('الدفاتر')} {d.book} · {tr('المعدود')}{' '}
                    {d.counted}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {printing ? (
        <SettlementPaper
          company={company?.tradeName ?? company?.legalName ?? ''}
          rep={repName}
          sheet={printing}
        />
      ) : null}
    </>
  );
}

function SettleForm({ repId, day, onSaved }: { repId: string; day: Day; onSaved: () => void }) {
  const [cash, setCash] = useState(compare(day.cashExpected, '0') > 0 ? day.cashExpected : '0');
  const [accountId, setAccountId] = useState('');
  const [counting, setCounting] = useState(false);
  const [counted, setCounted] = useState<Partial<Record<string, string>>>({});
  const [offsetId, setOffsetId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One id for this form: pressing save again after a lost answer settles once.
  const [id] = useState(() => crypto.randomUUID());

  const typed = (l: StockLine) => counted[keyOf(l)] ?? l.qty;
  const differs = day.stock.some((l) => {
    const n = typedNumber(typed(l), 4);
    return n !== null && compare(n, l.qty) !== 0;
  });

  async function submit() {
    setError(null);
    const received = typedNumber(cash, 2);
    if (received === null) return setError(tr('المبلغ غير صحيح.'));
    if (compare(received, '0') > 0 && !accountId) return setError(tr('اختر الحساب المستلم.'));
    const counts = day.stock.map((l) => ({
      itemId: l.itemId,
      ...(l.lotCode ? { lotCode: l.lotCode } : {}),
      qty: typedNumber(typed(l), 4),
    }));
    if (counting && counts.some((c) => c.qty === null)) {
      return setError(tr('الكمية غير صحيحة.'));
    }
    if (counting && differs && !offsetId) return setError(tr('اختر حساب فرق الجرد.'));
    setBusy(true);
    try {
      await api(`${DIST}/settlements`, {
        method: 'POST',
        body: {
          id,
          repId,
          cashReceived: received,
          date: day.date,
          ...(accountId ? { accountId } : {}),
          ...(counting ? { counts } : {}),
          ...(counting && differs ? { offsetAccountId: offsetId } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      onSaved();
      setBusy(false);
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  return (
    <section className="t-panel t-panel-b">
      <h2>{tr('توريد النقدية والجرد')}</h2>
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('المبلغ المستلم')}
        inputMode="decimal"
        value={cash}
        onChange={(e) => setCash(e.target.value)}
      />
      <SelectField
        label={tr('يدخل في حساب')}
        value={accountId}
        onChange={(e) => setAccountId(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {day.accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} · {a.name}
          </option>
        ))}
      </SelectField>
      {day.stock.length ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={counting}
            onChange={(e) => setCounting(e.target.checked)}
          />
          {tr('سأجرد البضاعة الموجودة على السيارة')}
        </label>
      ) : null}
      {counting ? <p className="t-muted">{tr('تأكد من مزامنة جوال المندوب قبل الجرد.')}</p> : null}
      {counting
        ? day.stock.map((l) => (
            <Field
              key={keyOf(l)}
              label={`${l.name}${l.lotCode ? ` (${l.lotCode})` : ''}`}
              hint={`${tr('الدفاتر')} ${l.qty} ${l.unit}`}
              inputMode="decimal"
              value={typed(l)}
              onChange={(e) => setCounted({ ...counted, [keyOf(l)]: e.target.value })}
            />
          ))
        : null}
      {counting && differs ? (
        <SelectField
          label={tr('حساب فرق الجرد')}
          value={offsetId}
          onChange={(e) => setOffsetId(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {day.offsetAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <button
        type="button"
        className="t-btn t-btn-primary"
        disabled={busy}
        onClick={() => void submit()}
      >
        {tr('تسجيل التسوية')}
      </button>
    </section>
  );
}
