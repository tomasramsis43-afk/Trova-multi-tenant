'use client';

import { isZero } from '@trova/money';
import { useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { POS_ERRORS } from '../../lib/messages/pos';
import { useSession } from '../../lib/session';
import { weighs } from '../../lib/sector-screens';
import type { Account, PosMethodView, PosShiftView } from '../../lib/types';
import {
  AccountOptions,
  DialogButtons,
  Pending,
  errorText,
  loadAccounts,
  money,
  useLoad,
} from '../purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../ui';
import { latin } from '../sales/common';
import { tr } from '../../lib/i18n';

const LIMIT = 100;

/** Closed drawers: what was counted against what should have been there. */
export function ShiftsPanel({ codes, manage }: { codes: Map<string, string>; manage: boolean }) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const { data, error, reload } = useLoad(
    () => api<PosShiftView[]>(`/v1/pos/shifts?limit=${LIMIT}`),
    '',
    POS_ERRORS,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  async function post(s: PosShiftView) {
    setBusy(s.id);
    setFailed(null);
    try {
      // Answers 200 also when the entry could not be written, with the reason inside.
      const res = await api<{ status: string; errorCode?: string }>(
        `/v1/pos/shifts/${s.id}/post-difference`,
        { method: 'POST' },
      );
      if (res.status !== 'posted') {
        setFailed(errorText(new ApiError(0, res.errorCode ?? 'POST_FAILED'), POS_ERRORS));
      }
    } catch (err) {
      setFailed(errorText(err, POS_ERRORS));
    } finally {
      setBusy(null);
      reload();
    }
  }

  return (
    <section className="t-panel" aria-labelledby="pos-shifts">
      <div className="t-panel-h">
        <h2 id="pos-shifts" style={{ margin: 0, fontSize: 16 }}>
          {tr('الورديات المغلقة')}
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          {tr('فرق الصندوق يُسجل بقيد عند إغلاق الوردية')}
        </span>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title={tr('لا توجد ورديات مغلقة')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الجهاز')}</th>
                <th>{tr('الفتح')}</th>
                <th>{tr('الإغلاق')}</th>
                <th className="n">{tr('رصيد الفتح')}</th>
                <th className="n">{tr('المتوقع نقدًا')}</th>
                <th className="n">{tr('المعدود')}</th>
                <th className="n">{tr('الفرق')}</th>
                <th className="n">{tr('غير نقدي')}</th>
                <th>{tr('قيد الفرق')}</th>
                {manage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data.map((s) => {
                const exact = isZero(s.difference);
                const waiting = !exact && !s.differencePosted;
                return (
                  <tr key={s.id}>
                    <td className="t-num">{codes.get(s.deviceId) ?? tr('؟')}</td>
                    <td className="t-num">{formatDateTime(s.openedAt)}</td>
                    <td className="t-num">{formatDateTime(s.closedAt)}</td>
                    <td className="n t-num">
                      {s.openingCash ? money(s.openingCash, currency) : ''}
                      {s.previousCounted && s.previousCounted !== s.openingCash ? (
                        <span className="t-sub t-error">
                          {tr('آخر إغلاق: {amount}', {
                            amount: money(s.previousCounted, currency),
                          })}
                        </span>
                      ) : null}
                    </td>
                    <td className="n t-num">{money(s.expected, currency)}</td>
                    <td className="n t-num">{money(s.counted, currency)}</td>
                    <td className="n t-num">{money(s.difference, currency)}</td>
                    <td className="n t-num">{money(s.nonCash, currency)}</td>
                    <td>
                      {exact ? (
                        <span className="t-muted">{tr('لا يوجد فرق')}</span>
                      ) : s.differencePosted ? (
                        <span className="t-badge is-ok">{tr('مرحّل')}</span>
                      ) : (
                        <>
                          <span className="t-badge is-bad">{tr('لم يُرحّل')}</span>
                          {s.differenceError ? (
                            <span className="t-sub">
                              {errorText(new ApiError(0, s.differenceError), POS_ERRORS)}
                            </span>
                          ) : null}
                        </>
                      )}
                    </td>
                    {manage ? (
                      <td>
                        {waiting ? (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary t-btn-sm"
                            aria-label={tr('ترحيل فرق {device} {at}', {
                              device: codes.get(s.deviceId) ?? '',
                              at: formatDateTime(s.closedAt),
                            })}
                            disabled={busy !== null}
                            aria-busy={busy === s.id}
                            onClick={() => void post(s)}
                          >
                            {tr('ترحيل الفرق')}
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(data?.length ?? 0) >= LIMIT ? (
        <div className="t-panel-f t-muted">
          {tr('تظهر أحدث {limit} وردية فقط.', { limit: LIMIT })}
        </div>
      ) : null}
    </section>
  );
}

interface MethodForm {
  /** Null for a new one. */
  id: string | null;
  name: string;
  accountId: string;
}

/** What the tills take besides cash, and where a drawer difference is posted. */
export function PaymentsPanel() {
  const { access } = useSession();
  const { data, error, reload } = useLoad(
    async () => {
      const [methods, settings, accounts] = await Promise.all([
        api<PosMethodView[]>('/v1/pos/payment-methods'),
        api<{
          cashDifferenceAccountId: string | null;
          returnLimit?: string;
          scalePrefix?: string;
          loyaltyEarnRate?: string;
          loyaltyPointValue?: string;
        }>('/v1/pos/settings'),
        loadAccounts(),
      ]);
      return { methods, settings, accounts };
    },
    '',
    POS_ERRORS,
  );
  const [form, setForm] = useState<MethodForm | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(done: string, fn: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setFailed(null);
    setNotice(null);
    try {
      await fn();
      setForm(null);
      setPicked(null);
      setNotice(done);
      reload();
    } catch (err) {
      setFailed(errorText(err, POS_ERRORS));
    } finally {
      setBusy(false);
    }
  }
  const saveMethod = (f: MethodForm) =>
    run(tr('حُفظت طريقة الدفع. تظهر على الأجهزة عند إعادة فتح شاشة الكاشير.'), () =>
      api(f.id ? `/v1/pos/payment-methods/${f.id}` : '/v1/pos/payment-methods', {
        method: f.id ? 'PATCH' : 'POST',
        body: { name: f.name.trim(), accountId: f.accountId },
      }),
    );
  const toggle = (m: PosMethodView) =>
    run(m.isActive ? tr('أُوقفت طريقة الدفع.') : tr('فُعّلت طريقة الدفع.'), () =>
      api(`/v1/pos/payment-methods/${m.id}`, { method: 'PATCH', body: { isActive: !m.isActive } }),
    );
  const saveAccount = (cashDifferenceAccountId: string) =>
    run(tr('حُفظ حساب فروق الصندوق.'), () =>
      api('/v1/pos/settings', { method: 'PUT', body: { cashDifferenceAccountId } }),
    );

  const [limit, setLimit] = useState<string | null>(null);
  const typedLimit = limit ?? data?.settings.returnLimit ?? '';
  const saveLimit = () =>
    run(tr('حُفظ حد المرتجعات.'), () =>
      api('/v1/pos/settings', { method: 'PUT', body: { returnLimit: typedLimit || null } }),
    );

  const [prefix, setPrefix] = useState<string | null>(null);
  const typedPrefix = prefix ?? data?.settings.scalePrefix ?? '';
  const savePrefix = () =>
    run(tr('حُفظ إعداد الميزان.'), () =>
      api('/v1/pos/settings', { method: 'PUT', body: { scalePrefix: typedPrefix || null } }),
    );

  const [earn, setEarn] = useState<string | null>(null);
  const [worth, setWorth] = useState<string | null>(null);
  const typedEarn = earn ?? data?.settings.loyaltyEarnRate ?? '';
  const typedWorth = worth ?? data?.settings.loyaltyPointValue ?? '';
  const rateOk = (v: string) => /^\d{1,6}(\.\d{1,6})?$/.test(v) && Number(v) > 0;
  const loyaltyOk =
    (typedEarn === '' && typedWorth === '') || (rateOk(typedEarn) && rateOk(typedWorth));
  const saveLoyalty = () =>
    run(tr('حُفظ إعداد النقاط.'), () =>
      api('/v1/pos/settings', {
        method: 'PUT',
        body: { loyaltyEarnRate: typedEarn || null, loyaltyPointValue: typedWorth || null },
      }),
    );

  const accountName = (accounts: Account[], id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.code} ${a.nameAr}` : tr('حساب غير متاح');
  };
  const saved = data?.settings.cashDifferenceAccountId ?? '';
  const account = picked ?? saved;

  return (
    <section className="t-panel" aria-labelledby="pos-payments">
      <div className="t-panel-h t-row">
        <h2 id="pos-payments" style={{ margin: 0, fontSize: 16 }}>
          {tr('طرق الدفع وفروق الصندوق')}
        </h2>
        <button
          type="button"
          className="t-btn t-btn-primary t-push"
          disabled={!data}
          onClick={() => {
            setFailed(null);
            setForm({ id: null, name: '', accountId: '' });
          }}
        >
          {tr('طريقة دفع جديدة')}
        </button>
      </div>
      {failed && !form ? <Alert tone="bad" title={failed} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : (
        <>
          {data.methods.length === 0 ? (
            <Empty title={tr('البيع نقدي فقط حاليًا')} icon="info">
              {tr(
                'أضف طريقة مثل «مدى» أو «تحويل بنكي» واختر الحساب الذي يصل إليه المبلغ. التحصيل نفسه يتم على جهاز الدفع، والكاشير يسجّل الطريقة فقط.',
              )}
            </Empty>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('الطريقة')}</th>
                    <th>{tr('الحساب')}</th>
                    <th>{tr('الحالة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.methods.map((m) => (
                    <tr key={m.id}>
                      <td>{m.name}</td>
                      <td>{accountName(data.accounts, m.accountId)}</td>
                      <td>
                        <span className={`t-badge ${m.isActive ? 'is-ok' : 'is-bad'}`}>
                          {m.isActive ? tr('نشطة') : tr('موقوفة')}
                        </span>
                      </td>
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={tr('تعديل {name}', { name: m.name })}
                            disabled={busy}
                            onClick={() => {
                              setFailed(null);
                              setForm({ id: m.id, name: m.name, accountId: m.accountId });
                            }}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={`${m.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')} ${m.name}`}
                            disabled={busy}
                            onClick={() => void toggle(m)}
                          >
                            {m.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="t-panel-b">
            <SelectField
              label={tr('حساب فروق الصندوق (العجز والزيادة)')}
              value={account}
              onChange={(e) => setPicked(e.target.value)}
            >
              <AccountOptions accounts={data.accounts} types={['expense', 'revenue']} />
            </SelectField>
            {saved ? null : (
              <p className="t-hint">
                {tr('بدون هذا الحساب تُغلق الوردية عاديًا، لكن فرق الصندوق لا يدخل الحسابات.')}
              </p>
            )}
          </div>
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !account || account === saved}
              onClick={() => void saveAccount(account)}
            >
              {tr('حفظ الحساب')}
            </button>
          </div>
        </>
      )}
      {form && data ? (
        <Dialog
          title={form.id ? tr('تعديل طريقة الدفع') : tr('طريقة دفع جديدة')}
          onClose={() => setForm(null)}
          footer={
            <DialogButtons
              onClose={() => setForm(null)}
              onSave={() => void saveMethod(form)}
              disabled={busy || !form.name.trim() || !form.accountId}
            />
          }
        >
          {failed ? <Alert tone="bad" title={failed} /> : null}
          <Field
            label={tr('الاسم كما يظهر للكاشير وعلى الإيصال')}
            maxLength={40}
            autoFocus
            value={form.name}
            placeholder={tr('مدى')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <SelectField
            label={tr('الحساب الذي يصل إليه المبلغ')}
            value={form.accountId}
            onChange={(e) => setForm({ ...form, accountId: e.target.value })}
          >
            <AccountOptions accounts={data.accounts} types={['asset']} />
          </SelectField>
        </Dialog>
      ) : null}
      {data ? (
        <div className="t-panel-b t-row">
          <Field
            label={tr('حد مرتجعات الكاشير في الوردية')}
            hint={tr('ما يتجاوزه يُقبل ويظهر للمدير للموافقة. فارغ: بلا حد.')}
            inputMode="decimal"
            value={typedLimit}
            onChange={(e) => setLimit(latin(e.target.value))}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || limit === null || !/^(\d+(\.\d+)?)?$/.test(typedLimit)}
            onClick={() => void saveLimit()}
          >
            {tr('حفظ الحد')}
          </button>
        </div>
      ) : null}
      {data ? (
        <div className="t-panel-b t-row">
          <Field
            label={tr('نقاط الولاء: نقاط لكل وحدة عملة')}
            hint={tr('مثال: 1 يعني نقطة لكل ريال أو جنيه. فارغ مع قيمة النقطة: بلا نقاط.')}
            inputMode="decimal"
            value={typedEarn}
            onChange={(e) => setEarn(latin(e.target.value))}
          />
          <Field
            label={tr('قيمة النقطة عند الخصم')}
            hint={tr('مثال: 0.05 يعني أن 100 نقطة تخصم 5.')}
            inputMode="decimal"
            value={typedWorth}
            onChange={(e) => setWorth(latin(e.target.value))}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || (earn === null && worth === null) || !loyaltyOk}
            onClick={() => void saveLoyalty()}
          >
            {tr('حفظ النقاط')}
          </button>
        </div>
      ) : null}
      {data?.settings.loyaltyEarnRate ? <Members /> : null}
      {data && (weighs(access.company.sector) || data.settings.scalePrefix) ? (
        <div className="t-panel-b t-row">
          <Field
            label={tr('أول رقمين في باركود الميزان')}
            hint={tr(
              'من 20 إلى 29. اضبط الميزان على: الرقمين، ثم 5 أرقام للصنف، ثم 5 أرقام للوزن بالجرام. سعر الصنف هو سعر الكيلو. فارغ: بلا ميزان.',
            )}
            inputMode="numeric"
            maxLength={2}
            value={typedPrefix}
            onChange={(e) => setPrefix(latin(e.target.value))}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || prefix === null || !/^(2\d)?$/.test(typedPrefix)}
            onClick={() => void savePrefix()}
          >
            {tr('حفظ إعداد الميزان')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** Who has points, highest first. */
function Members() {
  const { data, error, reload } = useLoad(() =>
    api<{ phone: string; points: number; used: number; sales: number }[]>(
      '/v1/pos/loyalty-members',
    ),
  );
  if (!data) return <Pending error={error} retry={reload} />;
  if (!data.length) return null;
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>{tr('الجوال')}</th>
            <th>{tr('النقاط')}</th>
            <th>{tr('نقاط مصروفة')}</th>
            <th>{tr('عدد الحركات')}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((m) => (
            <tr key={m.phone}>
              <td className="t-num">
                <bdi>{m.phone}</bdi>
              </td>
              <td className="t-num">{m.points}</td>
              <td className="t-num">{m.used}</td>
              <td className="t-num">{m.sales}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
