'use client';

import { CURRENCY_DECIMALS } from '@trova/money';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { today } from '../../../../lib/ledger';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { Account } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

interface Rate {
  currency: string;
  rateDate: string;
  rate: string;
  source: string;
}
interface Settings {
  saved: boolean;
  realizedAccountId: string | null;
}
type Draft = { currency: string; date: string; rate: string };

const SETTINGS = '/v1/accounting/fx-settings';

export default function FxPage() {
  const { access } = useSession();
  const manage = can(access, 'accounting.accounts.manage');
  const seeAccounts = can(access, 'accounting.accounts.view');
  const base = access.company.baseCurrency;
  const currencies = Object.keys(CURRENCY_DECIMALS).filter((c) => c !== base);

  const [rates, setRates] = useState<Rate[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, s, a] = await Promise.all([
        api<Rate[]>('/v1/accounting/fx-rates'),
        seeAccounts ? api<Settings>(SETTINGS) : null,
        seeAccounts ? api<Account[]>('/v1/accounting/accounts') : ([] as Account[]),
      ]);
      setRates(r);
      setSettings(s);
      setAccounts(
        a.filter(
          (x) =>
            x.type === 'revenue' &&
            x.isPostable &&
            x.isActive &&
            !x.controlKind &&
            (!x.currency || x.currency === base),
        ),
      );
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, [seeAccounts, base]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      await fn();
      setDraft(null);
      setChosen(null);
      setNotice(done);
      await load();
    } catch (err) {
      setFailure(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function open(of?: Rate) {
    setFailure(null);
    setDraft(
      of
        ? { currency: of.currency, date: of.rateDate, rate: of.rate }
        : { currency: currencies[0]!, date: today(), rate: '' },
    );
  }

  function saveRate(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api('/v1/accounting/fx-rates', { method: 'PUT', body: draft }),
      tr('حُفظ سعر الصرف.'),
    );
  }

  const account = chosen ?? settings?.realizedAccountId ?? '';

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('أسعار الصرف')}</h1>
          <p className="t-muted">
            {tr('سعر الوحدة الواحدة من العملة الأجنبية بعملة الشركة ({base}).', { base })}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-secondary" href="/accounting/fx/revaluation">
            {tr('إعادة التقييم')}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => open()}>
              {tr('سعر جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {failure && !draft ? <Alert tone="bad" title={failure} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}

      {settings ? (
        <section className="t-panel" style={{ marginBottom: 16 }}>
          <div className="t-panel-h">
            <b>{tr('حساب فروق الصرف المحققة')}</b>
          </div>
          <div className="t-panel-b">
            {!settings.saved ? (
              <Alert tone="warn" title={tr('لم يُحفظ حساب فروق الصرف بعد.')}>
                {tr('راجعه مع محاسبك ثم احفظه.')}
              </Alert>
            ) : null}
            <SelectField
              label={tr('الحساب')}
              value={account}
              disabled={!manage}
              onChange={(e) => setChosen(e.target.value)}
            >
              <option value="">{tr('اختر حسابًا')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {nameOf(a)}
                </option>
              ))}
            </SelectField>
          </div>
          {manage ? (
            <div className="t-panel-f">
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || !account}
                onClick={() =>
                  void run(
                    () => api(SETTINGS, { method: 'PUT', body: { realizedAccountId: account } }),
                    tr('حُفظ حساب فروق الصرف.'),
                  )
                }
              >
                {tr('حفظ الحساب')}
              </button>
              {!settings.saved && !settings.realizedAccountId ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api(`${SETTINGS}/suggested`, { method: 'POST' }),
                      tr('أُنشئ الحساب المقترح وحُفظ.'),
                    )
                  }
                >
                  {tr('إنشاء الحساب المقترح')}
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {!rates ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {rates.length === 0 ? (
            <Empty title={tr('لا توجد أسعار صرف بعد')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('العملة')}</th>
                    <th>{tr('التاريخ')}</th>
                    <th>{tr('السعر', undefined, 'fx')}</th>
                    {manage ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {rates.map((r) => (
                    <tr key={`${r.currency}-${r.rateDate}`}>
                      <td>{r.currency}</td>
                      <td className="t-num">{formatDate(r.rateDate)}</td>
                      <td className="t-num">{r.rate}</td>
                      {manage ? (
                        <td>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(r)}
                          >
                            {tr('تعديل')}
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {draft ? (
        <Dialog
          title={tr('سعر الصرف')}
          onClose={() => setDraft(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDraft(null)}>
                {tr('إلغاء')}
              </button>
              <button type="submit" form="fx-rate" className="t-btn t-btn-primary" disabled={busy}>
                {tr('حفظ')}
              </button>
            </>
          }
        >
          {failure ? <Alert tone="bad" title={failure} /> : null}
          <form id="fx-rate" onSubmit={saveRate}>
            <SelectField
              label={tr('العملة')}
              value={draft.currency}
              onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
            >
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('التاريخ')}
              type="date"
              required
              value={draft.date}
              onChange={(e) => setDraft({ ...draft, date: e.target.value })}
            />
            <Field
              label={tr('السعر', undefined, 'fx')}
              inputMode="decimal"
              dir="ltr"
              required
              pattern="\d{1,10}(\.\d{1,10})?"
              hint={tr('كم {base} تساوي وحدة واحدة من {currency}', {
                base,
                currency: draft.currency,
              })}
              value={draft.rate}
              onChange={(e) => setDraft({ ...draft, rate: e.target.value.trim() })}
            />
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
