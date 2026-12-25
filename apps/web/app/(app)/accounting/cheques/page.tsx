'use client';

import { useEffect, useState } from 'react';
import {
  Pending,
  errorText,
  exact,
  grid,
  money,
  positive,
  useLoad,
} from '../../../../components/purchases/common';
import { latin } from '../../../../components/sales/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const OWN = {
  CHEQUE_CLEARED: 'الشيك محصَّل أو مصروف بالفعل.',
  CHEQUE_BOUNCED: 'الشيك مرتد بالفعل.',
  CLEAR_BEFORE_CHEQUE: 'تاريخ التحصيل قبل تاريخ السند.',
  ACCOUNT_INVALID: 'اختر حساب صندوق أو بنك نشطًا.',
  ACCOUNT_INACTIVE: 'أحد حسابات القيد موقوف.',
  CREDIT_EXCEEDED: 'المبلغ أكبر من الرصيد الزائد المتاح.',
  REFUND_REVERSED: 'رد الرصيد معكوس بالفعل.',
  REVERSAL_BEFORE_REFUND: 'تاريخ العكس قبل تاريخ الرد.',
};

const SIDES = {
  in: {
    api: '/v1/sales/receipts',
    permission: 'sales.receipts',
    parties: '/v1/sales/customers?limit=200',
    query: 'customerId',
    title: 'شيكات العملاء (تحت التحصيل)',
    clear: 'تحصيل',
    refundTitle: 'رد رصيد زائد لعميل',
    party: 'العميل',
  },
  out: {
    api: '/v1/purchases/payments',
    permission: 'purchases.payments',
    parties: '/v1/purchases/suppliers?limit=200',
    query: 'supplierId',
    title: 'شيكاتنا للموردين (تحت الدفع)',
    clear: 'صرف',
    refundTitle: 'استرداد رصيد زائد من مورد',
    party: 'المورد',
  },
} as const;
type Side = keyof typeof SIDES;

interface Cheque {
  id: string;
  docNumber: string;
  party: string;
  amount: string;
  number: string;
  bankName: string;
  dueDate: string;
  status: 'pending' | 'cleared' | 'bounced';
}

interface Refund {
  id: string;
  number: string;
  date: string;
  party: string;
  amount: string;
  reversed: boolean;
}

interface Choice {
  id: string;
  code: string;
  nameAr: string;
}

const STATUS = {
  pending: { text: 'معلّق', tone: 'is-warn' },
  cleared: { text: 'تم', tone: 'is-ok' },
  bounced: { text: 'مرتد', tone: 'is-bad' },
} as const;

/** Pending and due within a week, or already past. */
const dueSoon = (c: Cheque) =>
  c.status === 'pending' && Date.parse(c.dueDate) - Date.parse(today()) <= 7 * 86_400_000;

function Register({ side }: { side: Side }) {
  const conf = SIDES[side];
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const clears = can(access, `${conf.permission}.create`);
  const bounces = can(access, `${conf.permission}.reverse`);
  const { data, error, reload } = useLoad(() => api<Cheque[]>(`${conf.api}/cheques`), side, OWN);
  const [soon, setSoon] = useState(false);
  const [doing, setDoing] = useState<{ cheque: Cheque; bounce: boolean } | null>(null);
  const [accounts, setAccounts] = useState<Choice[]>([]);
  const [date, setDate] = useState(today());
  const [accountId, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const rows = (data ?? []).filter((c) => !soon || dueSoon(c));

  async function open(cheque: Cheque, bounce: boolean) {
    setFailed(null);
    setDate(today());
    setReason('');
    setDoing({ cheque, bounce });
    if (bounce) return;
    try {
      const found = await api<{ accounts: (Choice & { isActive: boolean })[] }>(
        `${conf.api}/cheques/options`,
      );
      setAccounts(found.accounts.filter((a) => a.isActive));
    } catch (err) {
      setFailed(errorText(err, OWN));
    }
  }

  async function save() {
    if (!doing) return;
    setBusy(true);
    setFailed(null);
    try {
      await api(`${conf.api}/${doing.cheque.id}/${doing.bounce ? 'reverse' : 'clear'}`, {
        method: 'POST',
        body: doing.bounce ? { date, reason: reason.trim() } : { date, accountId },
      });
      setDoing(null);
      reload();
    } catch (err) {
      setFailed(errorText(err, OWN));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="t-panel" aria-label={tr(conf.title)}>
      <div className="t-panel-h t-row">
        <h2 style={{ margin: 0, fontSize: 16 }}>{tr(conf.title)}</h2>
        <label className="t-row t-push">
          <input type="checkbox" checked={soon} onChange={(e) => setSoon(e.target.checked)} />
          {tr('المستحقة خلال أسبوع فقط')}
        </label>
      </div>
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : rows.length === 0 ? (
        <Empty title={tr('لا توجد شيكات')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('رقم الشيك')}</th>
                <th>{tr('البنك')}</th>
                <th>{tr(conf.party)}</th>
                <th>{tr('السند')}</th>
                <th>{tr('الاستحقاق')}</th>
                <th className="n">{tr('المبلغ')}</th>
                <th>{tr('الحالة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="t-num">{c.number}</td>
                  <td>{c.bankName}</td>
                  <td>{c.party}</td>
                  <td className="t-num">{c.docNumber}</td>
                  <td className="t-num">
                    {formatDate(c.dueDate)}
                    {dueSoon(c) ? <span className="t-badge is-warn">{tr('قريب')}</span> : null}
                  </td>
                  <td className="n t-num">{money(c.amount, currency)}</td>
                  <td>
                    <span className={`t-badge ${STATUS[c.status].tone}`}>
                      {tr(STATUS[c.status].text)}
                    </span>
                  </td>
                  <td>
                    {c.status === 'pending' && clears ? (
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-btn-sm"
                        onClick={() => void open(c, false)}
                      >
                        {tr(conf.clear)}
                      </button>
                    ) : null}
                    {c.status === 'pending' && bounces ? (
                      <button
                        type="button"
                        className="t-btn t-btn-danger-quiet t-btn-sm"
                        onClick={() => void open(c, true)}
                      >
                        {tr('ارتداد')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {doing ? (
        <Dialog
          title={`${doing.bounce ? tr('ارتداد') : tr(conf.clear)} ${doing.cheque.number}`}
          onClose={() => setDoing(null)}
          footer={
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !date || (doing.bounce ? !reason.trim() : !accountId)}
              onClick={() => void save()}
            >
              {tr('تأكيد')}
            </button>
          }
        >
          {failed ? <Alert tone="bad" title={failed} /> : null}
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {doing.bounce ? (
            <>
              <p className="t-muted">{tr('يُعكس السند وتُفتح فواتيره من جديد.')}</p>
              <Field
                label={tr('السبب')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          ) : (
            <SelectField
              label={tr('الصندوق أو البنك')}
              value={accountId}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">{tr('اختر الحساب')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.nameAr}
                </option>
              ))}
            </SelectField>
          )}
        </Dialog>
      ) : null}
    </section>
  );
}

function Refunds({ side }: { side: Side }) {
  const conf = SIDES[side];
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const may = can(access, `${conf.permission}.reverse`);
  const list = useLoad(() => api<Refund[]>(`${conf.api}/refunds`), side, OWN);
  const options = useLoad(
    async () => {
      if (!may) return null;
      const form = await api<{ branches: (Choice & { isActive: boolean })[]; accounts: Choice[] }>(
        `${conf.api}/options`,
      );
      return {
        branches: form.branches.filter((b) => b.isActive),
        accounts: form.accounts,
      };
    },
    side,
    OWN,
  );
  const [partyId, setParty] = useState('');
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [typed, setTyped] = useState('');
  // Ask once the typing pauses, not on every letter.
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  // The list holds 200 at a time: the rest are found by name, code or phone.
  const found = useLoad(
    () =>
      may
        ? api<Choice[]>(q ? `${conf.parties}&q=${encodeURIComponent(q)}` : conf.parties)
        : Promise.resolve([]),
    q,
    OWN,
  );
  const parties = [
    ...(chosen && !found.data?.some((p) => p.id === chosen.id) ? [chosen] : []),
    ...(found.data ?? []),
  ];
  const [available, setAvailable] = useState<string | null>(null);
  const [branchId, setBranch] = useState('');
  const [accountId, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const branch = branchId || (options.data?.branches.length === 1 && options.data.branches[0]!.id);
  const valid =
    Boolean(partyId && branch && accountId) && positive(amount) && exact(amount, currency);

  async function pick(id: string) {
    setParty(id);
    setChosen(parties.find((p) => p.id === id) ?? null);
    setAvailable(null);
    if (!id) return;
    try {
      const found = await api<{ available: string | null }>(
        `${conf.api}/credit?${conf.query}=${id}`,
      );
      setAvailable(found.available);
    } catch (err) {
      setFailed(errorText(err, OWN));
    }
  }

  // Opened from a return: the customer it came from is already picked.
  useEffect(() => {
    const asked = side === 'in' ? new URLSearchParams(window.location.search).get('refund') : null;
    if (!asked || !may) return;
    void pick(asked);
    // They may be beyond the first 200, so their name is asked for on its own. A server not
    // yet redeployed refuses this, and the list then stands as it is.
    api<Choice[]>(`${conf.parties}&id=${encodeURIComponent(asked)}`)
      .then((rows) => {
        // Not over a choice made while the answer was on its way.
        if (rows[0]) setChosen((now) => (now && now.id !== asked ? now : rows[0]!));
      })
      .catch(() => {});
    // Once, on opening.
  }, []);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
      list.reload();
      await pick(partyId);
    } catch (err) {
      setFailed(errorText(err, OWN));
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      await api(`${conf.api}/refunds`, {
        method: 'POST',
        body: {
          requestId,
          partyId,
          branchId: branch,
          accountId,
          date: today(),
          amount,
        },
      });
      setRequestId(crypto.randomUUID());
      setAmount('');
    });
  const reverse = (r: Refund) =>
    run(() =>
      api(`${conf.api}/refunds/${r.id}/reverse`, {
        method: 'POST',
        body: { date: today(), reason: tr('عكس رد الرصيد') },
      }),
    );

  return (
    <section className="t-panel" aria-label={tr(conf.refundTitle)}>
      <div className="t-panel-h">
        <h2 style={{ margin: 0, fontSize: 16 }}>{tr(conf.refundTitle)}</h2>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {options.data ? (
        <div className="t-panel-b">
          {found.error ? <Alert tone="bad" title={found.error} /> : null}
          <div style={grid}>
            <Field
              label={tr('بحث بالاسم أو الرقم')}
              type="search"
              maxLength={100}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            <SelectField
              label={tr(conf.party)}
              value={partyId}
              onChange={(e) => void pick(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('الفرع')}
              value={branch || ''}
              onChange={(e) => setBranch(e.target.value)}
            >
              <option value="">{tr('اختر الفرع')}</option>
              {options.data.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} {b.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('الصندوق أو البنك')}
              value={accountId}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">{tr('اختر الحساب')}</option>
              {options.data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.nameAr}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('المبلغ')}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(latin(e.target.value))}
            />
          </div>
          {available === null ? null : (
            <p className="t-muted" role="status">
              {tr('المتاح للرد: {amount}', { amount: money(available, currency) })}
            </p>
          )}
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || !valid}
            onClick={() => void save()}
          >
            {tr('تسجيل الرد')}
          </button>
        </div>
      ) : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table">
            <tbody>
              {list.data.map((r) => (
                <tr key={r.id}>
                  <td className="t-num">{r.number}</td>
                  <td className="t-num">{formatDate(r.date)}</td>
                  <td>{r.party}</td>
                  <td className="n t-num">{money(r.amount, currency)}</td>
                  <td>
                    {r.reversed ? (
                      <span className="t-badge is-bad">{tr('معكوس')}</span>
                    ) : may ? (
                      <button
                        type="button"
                        className="t-btn t-btn-danger-quiet t-btn-sm"
                        disabled={busy}
                        onClick={() => void reverse(r)}
                      >
                        {tr('عكس')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export default function ChequesPage() {
  const { access } = useSession();
  const sides = (['in', 'out'] as const).filter(
    (s) =>
      access.modules.includes(s === 'in' ? 'sales' : 'purchases') &&
      can(access, `${SIDES[s].permission}.view`),
  );
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الشيكات ورد الأرصدة')}</h1>
          <p className="t-muted">{tr('الشيكات الآجلة حتى تحصيلها أو صرفها، ورد الرصيد الزائد')}</p>
        </div>
      </div>
      {sides.map((s) => (
        <Register key={s} side={s} />
      ))}
      {sides.map((s) => (
        <Refunds key={s} side={s} />
      ))}
    </>
  );
}
