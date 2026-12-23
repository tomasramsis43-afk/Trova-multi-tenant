'use client';

import { CURRENCY_DECIMALS } from '@trova/money';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { messageFor } from '../../../../../lib/errors';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import type { Account } from '../../../../../lib/types';
import { tr, nameOf } from '../../../../../lib/i18n';

interface Row {
  accountId: string;
  side: 'ar' | 'ap';
  partyId: string | null;
  name: string | null;
  fx: string;
  base: string;
  revalued: string | null;
  adjustment: string | null;
  kind: 'unrealized' | 'cleared';
}
interface Currency {
  currency: string;
  rate: string | null;
  blocked: 'done' | 'later' | null;
  rows: Row[];
  gain: string;
  loss: string;
}
interface Preview {
  date: string;
  currencies: Currency[];
}
interface Run {
  id: string;
  date: string;
  currency: string;
  rate: string;
  gain: string;
  loss: string;
  reversed: boolean;
}
interface Accounts {
  saved: boolean;
  gainAccountId: string | null;
  lossAccountId: string | null;
}

const RUNS = '/v1/accounting/fx-revaluations';
const ACCOUNTS = '/v1/accounting/fx-settings/unrealized';
const RATE = /^\d{1,10}(\.\d{1,10})?$/;

/** The last day of the month before today: the usual period end. */
function lastMonthEnd(): string {
  const d = new Date(`${today().slice(0, 7)}-01T00:00:00.000Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

export default function FxRevaluationPage() {
  const { access } = useSession();
  const post = can(access, 'accounting.journal.post');
  const undo = can(access, 'accounting.journal.reverse');
  const manage = can(access, 'accounting.accounts.manage');
  const seeAccounts = can(access, 'accounting.accounts.view');
  const base = access.company.baseCurrency;
  const money = (v: string, currency = base) =>
    formatAmount(v, CURRENCY_DECIMALS[currency as keyof typeof CURRENCY_DECIMALS] ?? 2);

  const [date, setDate] = useState(lastMonthEnd);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [settings, setSettings] = useState<Accounts | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [chosen, setChosen] = useState<Partial<Accounts>>({});
  const [reversing, setReversing] = useState<Run | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, s, a] = await Promise.all([
        api<Run[]>(RUNS),
        seeAccounts ? api<Accounts>(ACCOUNTS) : null,
        seeAccounts ? api<Account[]>('/v1/accounting/accounts') : ([] as Account[]),
      ]);
      setRuns(r);
      setSettings(s);
      setAccounts(a.filter((x) => x.isPostable && x.isActive && !x.controlKind));
    } catch (err) {
      setFailure(messageFor(err));
    }
  }, [seeAccounts]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setFailure(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function show() {
    const typed = Object.entries(rates)
      .filter(([, v]) => v)
      .map(([c, v]) => `${c}:${v}`);
    const query = new URLSearchParams({ date });
    if (typed.length) query.set('rates', typed.join(','));
    const p = await api<Preview>(`${RUNS}/preview?${query}`);
    setPreview(p);
    setRates(Object.fromEntries(p.currencies.map((c) => [c.currency, c.rate ?? ''])));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(show);
  }

  const ready = preview?.currencies.filter((c) => !c.blocked) ?? [];
  // What is posted is what was shown: a changed rate has to be previewed again.
  const stale =
    (preview !== null && preview.date !== date) ||
    ready.some((c) => (rates[c.currency] ?? '') !== (c.rate ?? ''));
  const missing = ready.some((c) => !c.rate);

  function confirm() {
    void run(async () => {
      await api(RUNS, {
        method: 'POST',
        body: {
          date: preview!.date,
          rates: ready.map((c) => ({ currency: c.currency, rate: c.rate })),
        },
      });
      setPreview(null);
      setNotice(tr('رُحّلت إعادة التقييم، وقيدها العكسي بتاريخ اليوم التالي.'));
      await load();
    });
  }

  const gainAccount = chosen.gainAccountId ?? settings?.gainAccountId ?? '';
  const lossAccount = chosen.lossAccountId ?? settings?.lossAccountId ?? '';
  const picker = (
    label: string,
    type: 'revenue' | 'expense',
    value: string,
    key: 'gainAccountId' | 'lossAccountId',
  ) => (
    <SelectField
      label={label}
      value={value}
      disabled={!manage}
      onChange={(e) => setChosen({ ...chosen, [key]: e.target.value })}
    >
      <option value="">{tr('اختر حسابًا')}</option>
      {accounts
        .filter((a) => a.type === type && (!a.currency || a.currency === base))
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {nameOf(a)}
          </option>
        ))}
    </SelectField>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('إعادة تقييم العملات')}</h1>
          <p className="t-muted">
            {tr(
              'أرصدة العملاء والموردين المفتوحة بعملة أجنبية بسعر نهاية الفترة. فرق التقييم غير محقق ويُعكس تلقائيًا في اليوم التالي (قبل تقييم آخر السنة أنشئ السنة التالية).',
            )}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-secondary" href="/accounting/fx">
            {tr('أسعار الصرف')}
          </Link>
        </div>
      </div>
      {failure ? <Alert tone="bad" title={failure} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}

      <section className="t-panel" style={{ marginBottom: 16 }}>
        <form onSubmit={submit}>
          <div className="t-panel-b">
            <Field
              label={tr('تاريخ التقييم')}
              type="date"
              required
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setRates({});
                setPreview(null);
              }}
            />
            {ready.map((c) => (
              <Field
                key={c.currency}
                label={tr('سعر {currency}', { currency: c.currency })}
                inputMode="decimal"
                dir="ltr"
                pattern={RATE.source.slice(1, -1)}
                hint={tr('كم {base} تساوي وحدة واحدة من {currency}', {
                  base,
                  currency: c.currency,
                })}
                value={rates[c.currency] ?? ''}
                onChange={(e) => setRates({ ...rates, [c.currency]: e.target.value.trim() })}
              />
            ))}
          </div>
          <div className="t-panel-f">
            <button type="submit" className="t-btn t-btn-secondary" disabled={busy}>
              {tr('معاينة')}
            </button>
            {post && ready.length > 0 ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || stale || missing}
                onClick={confirm}
              >
                {tr('ترحيل التقييم')}
              </button>
            ) : null}
          </div>
        </form>
      </section>

      {preview && preview.currencies.length === 0 ? (
        <Alert tone="info" title={tr('لا توجد أرصدة بعملة أجنبية في هذا التاريخ.')} />
      ) : null}
      {preview?.currencies.map((c) => (
        <section className="t-panel" key={c.currency} style={{ marginBottom: 16 }}>
          <div className="t-panel-h">
            <b>{c.currency}</b>
            <span className="t-muted">
              {tr('أرباح {gain} · خسائر {loss}', { gain: money(c.gain), loss: money(c.loss) })}
            </span>
          </div>
          {c.blocked ? (
            <Alert
              tone="warn"
              title={
                c.blocked === 'done'
                  ? tr('قُيّمت هذه العملة في هذا التاريخ.')
                  : tr('يوجد تقييم لهذه العملة بتاريخ أحدث.')
              }
            />
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الطرف')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('الرصيد ({currency})', { currency: c.currency })}</th>
                  <th>{tr('في الدفاتر')}</th>
                  <th>{tr('بعد التقييم')}</th>
                  <th>{tr('الفرق')}</th>
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  // Customers owe by debits; what a supplier is owed is shown as it reads.
                  <tr key={`${r.accountId}-${r.partyId}`}>
                    <td>{r.name ?? tr('بدون طرف')}</td>
                    <td>
                      {r.side === 'ar' ? tr('عميل') : tr('مورد')}
                      {r.kind === 'cleared' ? tr(' (تصفية فرق متبقٍ)') : ''}
                    </td>
                    <td className="t-num">
                      {money(r.side === 'ar' ? r.fx : negate(r.fx), c.currency)}
                    </td>
                    <td className="t-num">{money(r.side === 'ar' ? r.base : negate(r.base))}</td>
                    <td className="t-num">
                      {r.revalued === null
                        ? '—'
                        : money(r.side === 'ar' ? r.revalued : negate(r.revalued))}
                    </td>
                    <td className="t-num">
                      {r.adjustment === null
                        ? '—'
                        : `${r.adjustment.startsWith('-') ? tr('خسارة') : tr('ربح')} ${money(r.adjustment.replace('-', ''))}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {settings ? (
        <section className="t-panel" style={{ marginBottom: 16 }}>
          <div className="t-panel-h">
            <b>{tr('حسابات فروق الصرف غير المحققة')}</b>
          </div>
          <div className="t-panel-b">
            {picker(tr('حساب الأرباح'), 'revenue', gainAccount, 'gainAccountId')}
            {picker(tr('حساب الخسائر'), 'expense', lossAccount, 'lossAccountId')}
          </div>
          {manage ? (
            <div className="t-panel-f">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy || !gainAccount || !lossAccount}
                onClick={() =>
                  void run(async () => {
                    await api(ACCOUNTS, {
                      method: 'PUT',
                      body: { gainAccountId: gainAccount, lossAccountId: lossAccount },
                    });
                    setChosen({});
                    setNotice(tr('حُفظت الحسابات.'));
                    await load();
                  })
                }
              >
                {tr('حفظ الحسابات')}
              </button>
              {!settings.gainAccountId || !settings.lossAccountId ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`${ACCOUNTS}/suggested`, { method: 'POST' });
                      setChosen({});
                      setNotice(tr('أُنشئت الحسابات المقترحة وحُفظت.'));
                      await load();
                    })
                  }
                >
                  {tr('إنشاء الحسابات المقترحة')}
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {!runs ? (
        failure ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          <div className="t-panel-h">
            <b>{tr('عمليات التقييم')}</b>
          </div>
          {runs.length === 0 ? (
            <Empty title={tr('لا توجد عمليات تقييم بعد')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('التاريخ')}</th>
                    <th>{tr('العملة')}</th>
                    <th>{tr('السعر', undefined, 'fx')}</th>
                    <th>{tr('أرباح')}</th>
                    <th>{tr('خسائر')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td className="t-num">{formatDate(r.date)}</td>
                      <td>{r.currency}</td>
                      <td className="t-num">{r.rate}</td>
                      <td className="t-num">{money(r.gain)}</td>
                      <td className="t-num">{money(r.loss)}</td>
                      <td>
                        {r.reversed ? (
                          <span className="t-muted">{tr('ملغاة')}</span>
                        ) : undo ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setReversing(r)}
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
          )}
        </section>
      )}

      {reversing ? (
        <Dialog
          title={tr('عكس إعادة التقييم')}
          onClose={() => setReversing(null)}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setReversing(null)}
              >
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy}
                onClick={() => {
                  const id = reversing.id;
                  setReversing(null);
                  void run(async () => {
                    await api(`${RUNS}/${id}/reverse`, { method: 'POST' });
                    setPreview(null);
                    setNotice(tr('أُلغيت إعادة التقييم بقيود عكسية.'));
                    await load();
                  });
                }}
              >
                {tr('تأكيد العكس')}
              </button>
            </>
          }
        >
          <p>
            {tr('تُلغى قيود تقييم {currency} بتاريخ {date} بقيود عكسية بنفس تواريخها.', {
              currency: reversing.currency,
              date: formatDate(reversing.date),
            })}
          </p>
        </Dialog>
      ) : null}
    </>
  );
}

const negate = (v: string) => (v.startsWith('-') ? v.slice(1) : /[1-9]/.test(v) ? `-${v}` : v);
