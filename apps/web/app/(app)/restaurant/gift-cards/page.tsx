'use client';

import { useRef, useState, type FormEvent } from 'react';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import { R, useBranch, useLive, useRun, type Named } from '../../../../components/restaurant/data';
import { Alert, Empty, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDateTime } from '../../../../lib/format';
import { parseAmount } from '../../../../lib/pos/amount';
import { tr } from '../../../../lib/i18n';

interface Card {
  id: string;
  code: string;
  holder: string | null;
  phone: string | null;
  balance: string;
}
interface Detail extends Card {
  entries: { id: string; kind: string; amount: string; createdAt: string }[];
}

const KINDS: Record<string, string> = {
  load: 'شحن',
  refund: 'استرداد',
  redeem: 'دفع',
  return: 'مردود',
};

export default function GiftCardsPage() {
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const cards = useLive(
    () => api<Card[]>(`${R}/gift-cards?search=${encodeURIComponent(search)}`),
    `cards:${search}`,
  );
  const accounts = useLive(() => api<Named[]>(`${R}/gift-cards/accounts`), 'gift-accounts');
  const detail = useLive(
    () => api<Detail>(`${R}/gift-cards/${open}`),
    open ? `card:${open}` : null,
  );
  const { busy, error, run } = useRun();
  const [form, setForm] = useState({ code: '', holder: '', phone: '', amount: '' });
  const [account, setAccount] = useState('');
  /** The id of a request whose answer never came: trying again must not load twice. */
  const pending = useRef<{ key: string; id: string } | null>(null);

  const accountId = account || accounts.data?.[0]?.id || '';
  const amount = parseAmount(form.amount);
  const ready = amount !== null && Number(amount) > 0 && !!accountId && !!branchId;

  function requestId(key: string): string {
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    return pending.current.id;
  }

  const reload = () => {
    void cards.reload();
    void detail.reload();
  };

  function load(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const body = {
      branchId,
      accountId,
      amount: amount!,
      ...(open
        ? { cardId: open }
        : {
            ...(form.code.trim() ? { code: form.code.trim() } : {}),
            ...(form.holder.trim() ? { holder: form.holder.trim() } : {}),
            ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
          }),
    };
    void run(async () => {
      const made = await api<Detail>(`${R}/gift-cards`, {
        method: 'POST',
        body: { requestId: requestId(JSON.stringify(body)), ...body },
      });
      pending.current = null;
      setForm({ code: '', holder: '', phone: '', amount: '' });
      setOpen(made.id);
    }).then(reload);
  }

  function refund() {
    if (!ready || !open) return;
    const body = { branchId, accountId, amount: amount! };
    void run(async () => {
      await api(`${R}/gift-cards/${open}/refund`, {
        method: 'POST',
        body: { requestId: requestId(`refund:${open}:${JSON.stringify(body)}`), ...body },
      });
      pending.current = null;
      setForm({ code: '', holder: '', phone: '', amount: '' });
    }).then(reload);
  }

  const failed = branchError ?? cards.error ?? accounts.error ?? detail.error;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('بطاقات الهدايا والأرصدة')}</h1>
          <p>{tr('بيع بطاقة أو شحن رصيد لعميل، ويُدفع منها في الكاشير.')}</p>
        </div>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
        </div>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      <div className="rs-cols">
        <section className="t-panel" aria-label={tr('البطاقات')}>
          <div className="t-panel-h">
            <h2>{tr('البطاقات')}</h2>
          </div>
          <input
            className="t-input"
            type="search"
            aria-label={tr('بحث بالرمز أو الجوال أو الاسم')}
            placeholder={tr('بحث بالرمز أو الجوال أو الاسم')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {!cards.data ? (
            failed ? null : (
              <Loading />
            )
          ) : !cards.data.length ? (
            <Empty title={tr('لا توجد بطاقات بعد')} />
          ) : (
            <ul className="t-list">
              {cards.data.map((c) => (
                <li key={c.id} className="t-list-row">
                  <button
                    type="button"
                    className="t-btn t-btn-ghost rs-grow"
                    aria-pressed={open === c.id}
                    onClick={() => setOpen(open === c.id ? null : c.id)}
                  >
                    <span className="t-num">{c.code}</span>
                    {c.holder ? ` ${c.holder}` : ''}
                  </button>
                  <b className="t-num">{formatAmount(c.balance)}</b>
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="rs-side">
          <form className="t-panel" aria-label={tr('الشحن')} onSubmit={load}>
            <div className="t-panel-h">
              <h2>
                {open && detail.data
                  ? tr('شحن البطاقة {code}', { code: detail.data.code })
                  : tr('بطاقة جديدة')}
              </h2>
            </div>
            {open ? null : (
              <>
                <label className="t-field">
                  <span>{tr('رمز البطاقة (اتركه فارغًا لتوليده)')}</span>
                  <input
                    className="t-input"
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                  />
                </label>
                <label className="t-field">
                  <span>{tr('اسم العميل')}</span>
                  <input
                    className="t-input"
                    value={form.holder}
                    onChange={(e) => setForm({ ...form, holder: e.target.value })}
                  />
                </label>
                <label className="t-field">
                  <span>{tr('الجوال')}</span>
                  <input
                    className="t-input"
                    inputMode="tel"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                </label>
              </>
            )}
            <label className="t-field">
              <span>{tr('المبلغ')}</span>
              <input
                className="t-input t-num"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </label>
            <SelectField
              label={tr('الخزينة أو البنك')}
              value={accountId}
              onChange={(e) => setAccount(e.target.value)}
            >
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </SelectField>
            <p className="t-muted">
              {tr('إذا اخترت درج كاشير عليه وردية مفتوحة، يُحسب المبلغ ضمن ما في الدرج.')}
            </p>
            <div className="t-row">
              <button type="submit" className="t-btn t-btn-primary" disabled={busy || !ready}>
                {open ? tr('شحن الرصيد') : tr('بيع البطاقة')}
              </button>
              {open ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  disabled={busy || !ready}
                  onClick={refund}
                >
                  {tr('استرداد المبلغ للعميل')}
                </button>
              ) : null}
            </div>
          </form>
          {open && detail.data ? (
            <section className="t-panel" aria-label={tr('حركة البطاقة')}>
              <div className="t-panel-h">
                <h2>{tr('حركة البطاقة')}</h2>
              </div>
              <p>
                {tr('الرصيد')} <b className="t-num">{formatAmount(detail.data.balance)}</b>
              </p>
              <ul className="t-list">
                {detail.data.entries.map((e) => (
                  <li key={e.id} className="t-list-row">
                    <span className="rs-grow">{tr(KINDS[e.kind] ?? e.kind)}</span>
                    <span className="t-muted t-num">{formatDateTime(e.createdAt)}</span>
                    <b className="t-num">{formatAmount(e.amount)}</b>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
