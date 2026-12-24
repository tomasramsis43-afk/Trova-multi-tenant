'use client';

import { useState, type FormEvent } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { POS_ERRORS } from '../../lib/messages/pos';
import { useSession } from '../../lib/session';
import {
  AccountOptions,
  Pending,
  errorText,
  exact,
  grid,
  money,
  positive,
  useLoad,
} from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Field, SelectField } from '../ui';
import type { Account } from '../../lib/types';
import { tr } from '../../lib/i18n';

interface OpenShift {
  id: string;
  device: string;
  cashAccountId: string;
  openedAt: string;
  openingCash: string;
  previousCounted?: string | null;
  revoked?: boolean;
  moves: {
    id: string;
    kind: 'in' | 'out';
    amount: string;
    accountId: string;
    note: string;
    createdAt: string;
  }[];
}

interface Open {
  accounts: Account[];
  shifts: OpenShift[];
}

const KIND = { in: 'إيداع في الدرج', out: 'سحب من الدرج' } as const;
const OWN = {
  ...POS_ERRORS,
  SHIFT_CLOSED: 'أُغلقت الوردية. حدّث الصفحة.',
  ACCOUNT_INVALID: 'اختر حسابًا غير حساب صندوق هذا الجهاز.',
  CASH_MOVE_NEEDS_APPROVAL:
    'سياسة الشركة تتطلب موافقة على هذا المبلغ. اصرفه بسند مصروفات أو قيد يومية.',
  REQUEST_ID_REUSED: 'سُجلت حركة بهذا الطلب من قبل. راجع القائمة ثم أعد المحاولة.',
};

function MoveForm({
  shift,
  accounts,
  onSaved,
}: {
  shift: OpenShift;
  accounts: Account[];
  onSaved: () => void;
}) {
  const currency = useSession().access.company.baseCurrency;
  // One id per move, so a second press cannot move the cash twice.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<'in' | 'out'>('out');
  const [amount, setAmount] = useState('');
  const [accountId, setAccount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paid = amount.trim();
  const valid = positive(paid) && exact(paid, currency) && accountId && note.trim();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/pos/shifts/${shift.id}/cash-moves`, {
        method: 'POST',
        body: { requestId, kind, amount: paid, accountId, note: note.trim() },
      });
      setRequestId(crypto.randomUUID());
      setAmount('');
      setNote('');
      onSaved();
    } catch (err) {
      setError(errorText(err, OWN));
      if (err instanceof ApiError && err.code === 'REQUEST_ID_REUSED') {
        setRequestId(crypto.randomUUID());
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="t-panel-b" onSubmit={save}>
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <SelectField
          label={tr('الحركة')}
          value={kind}
          onChange={(e) => setKind(e.target.value === 'in' ? 'in' : 'out')}
        >
          <option value="out">{tr(KIND.out)}</option>
          <option value="in">{tr(KIND.in)}</option>
        </SelectField>
        <Field
          label={tr('المبلغ')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(latin(e.target.value))}
        />
        <SelectField
          label={kind === 'out' ? tr('إلى حساب') : tr('من حساب')}
          value={accountId}
          onChange={(e) => setAccount(e.target.value)}
        >
          <AccountOptions accounts={accounts.filter((a) => a.id !== shift.cashAccountId)} />
        </SelectField>
        <Field label={tr('السبب')} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <button type="submit" className="t-btn t-btn-secondary" disabled={busy || !valid}>
        {tr('تسجيل الحركة')}
      </button>
    </form>
  );
}

/** The device was stopped, so the drawer is counted and closed from here. */
function CloseRevoked({ shift, onClosed }: { shift: OpenShift; onClosed: () => void }) {
  const currency = useSession().access.company.baseCurrency;
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\d+(\.\d+)?$/.test(cash) && exact(cash, currency);
  async function close(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/pos/shifts/${shift.id}/close-revoked`, { method: 'POST', body: { cash } });
      onClosed();
    } catch (err) {
      setError(errorText(err, OWN));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="t-panel-b" onSubmit={close}>
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('النقدية المعدودة في الدرج')}
        hint={tr('الجهاز موقوف. زامن مبيعاته أولًا إن أمكن.')}
        inputMode="decimal"
        value={cash}
        onChange={(e) => setCash(latin(e.target.value))}
      />
      <button type="submit" className="t-btn t-btn-danger-quiet" disabled={busy || !valid}>
        {tr('إغلاق الوردية')}
      </button>
    </form>
  );
}

/** Drawers open now: what was moved in or out of each, apart from sales. */
export function OpenShiftsPanel() {
  const currency = useSession().access.company.baseCurrency;
  const { data, error, reload } = useLoad(() => api<Open>('/v1/pos/shifts/open'), '', POS_ERRORS);
  return (
    <section className="t-panel" aria-labelledby="pos-open">
      <div className="t-panel-h">
        <h2 id="pos-open" style={{ margin: 0, fontSize: 16 }}>
          {tr('ورديات مفتوحة: إيداع وسحب نقدية')}
        </h2>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.shifts.length === 0 ? (
        <div className="t-panel-b t-muted">{tr('لا توجد وردية مفتوحة.')}</div>
      ) : (
        data.shifts.map((s) => (
          <div key={s.id}>
            <div className="t-panel-b">
              <b>{s.device}</b>{' '}
              <span className="t-muted">{tr('منذ {at}', { at: formatDateTime(s.openedAt) })}</span>
              <ul>
                <li>{tr('رصيد الافتتاح: {amount}', { amount: money(s.openingCash, currency) })}</li>
                {s.previousCounted && s.previousCounted !== s.openingCash ? (
                  <li className="t-error">
                    {tr('يختلف عن آخر إغلاق: {amount}', {
                      amount: money(s.previousCounted, currency),
                    })}
                  </li>
                ) : null}
                {s.moves.map((m) => (
                  <li key={m.id}>
                    {tr(KIND[m.kind])} {money(m.amount, currency)}
                    {tr('،')} {data.accounts.find((a) => a.id === m.accountId)?.nameAr}
                    {tr('،')} {m.note} ({formatDateTime(m.createdAt)})
                  </li>
                ))}
              </ul>
            </div>
            <MoveForm shift={s} accounts={data.accounts} onSaved={reload} />
            {s.revoked ? <CloseRevoked shift={s} onClosed={reload} /> : null}
          </div>
        ))
      )}
    </section>
  );
}
