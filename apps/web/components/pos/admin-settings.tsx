'use client';

import { isZero } from '@trova/money';
import { useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { POS_ERRORS } from '../../lib/messages/pos';
import { useSession } from '../../lib/session';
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
          الورديات المغلقة
        </h2>
        <span className="t-muted" style={{ fontSize: 13 }}>
          فرق الصندوق يُسجل بقيد عند إغلاق الوردية
        </span>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : data.length === 0 ? (
        <Empty title="لا توجد ورديات مغلقة" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الجهاز</th>
                <th>الفتح</th>
                <th>الإغلاق</th>
                <th className="n">المتوقع نقدًا</th>
                <th className="n">المعدود</th>
                <th className="n">الفرق</th>
                <th className="n">غير نقدي</th>
                <th>قيد الفرق</th>
                {manage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data.map((s) => {
                const exact = isZero(s.difference);
                const waiting = !exact && !s.differencePosted;
                return (
                  <tr key={s.id}>
                    <td className="t-num">{codes.get(s.deviceId) ?? '؟'}</td>
                    <td className="t-num">{formatDateTime(s.openedAt)}</td>
                    <td className="t-num">{formatDateTime(s.closedAt)}</td>
                    <td className="n t-num">{money(s.expected, currency)}</td>
                    <td className="n t-num">{money(s.counted, currency)}</td>
                    <td className="n t-num">{money(s.difference, currency)}</td>
                    <td className="n t-num">{money(s.nonCash, currency)}</td>
                    <td>
                      {exact ? (
                        <span className="t-muted">لا يوجد فرق</span>
                      ) : s.differencePosted ? (
                        <span className="t-badge is-ok">مرحّل</span>
                      ) : (
                        <>
                          <span className="t-badge is-bad">لم يُرحّل</span>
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
                            aria-label={`ترحيل فرق ${codes.get(s.deviceId) ?? ''} ${formatDateTime(s.closedAt)}`}
                            disabled={busy !== null}
                            aria-busy={busy === s.id}
                            onClick={() => void post(s)}
                          >
                            ترحيل الفرق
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
        <div className="t-panel-f t-muted">{`تظهر أحدث ${LIMIT} وردية فقط.`}</div>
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
  const { data, error, reload } = useLoad(
    async () => {
      const [methods, settings, accounts] = await Promise.all([
        api<PosMethodView[]>('/v1/pos/payment-methods'),
        api<{ cashDifferenceAccountId: string | null }>('/v1/pos/settings'),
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
    run('حُفظت طريقة الدفع. تظهر على الأجهزة عند إعادة فتح شاشة الكاشير.', () =>
      api(f.id ? `/v1/pos/payment-methods/${f.id}` : '/v1/pos/payment-methods', {
        method: f.id ? 'PATCH' : 'POST',
        body: { name: f.name.trim(), accountId: f.accountId },
      }),
    );
  const toggle = (m: PosMethodView) =>
    run(m.isActive ? 'أُوقفت طريقة الدفع.' : 'فُعّلت طريقة الدفع.', () =>
      api(`/v1/pos/payment-methods/${m.id}`, { method: 'PATCH', body: { isActive: !m.isActive } }),
    );
  const saveAccount = (cashDifferenceAccountId: string) =>
    run('حُفظ حساب فروق الصندوق.', () =>
      api('/v1/pos/settings', { method: 'PUT', body: { cashDifferenceAccountId } }),
    );

  const accountName = (accounts: Account[], id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.code} ${a.nameAr}` : 'حساب غير متاح';
  };
  const saved = data?.settings.cashDifferenceAccountId ?? '';
  const account = picked ?? saved;

  return (
    <section className="t-panel" aria-labelledby="pos-payments">
      <div className="t-panel-h t-row">
        <h2 id="pos-payments" style={{ margin: 0, fontSize: 16 }}>
          طرق الدفع وفروق الصندوق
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
          طريقة دفع جديدة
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
            <Empty title="البيع نقدي فقط حاليًا" icon="info">
              أضف طريقة مثل «مدى» أو «تحويل بنكي» واختر الحساب الذي يصل إليه المبلغ. التحصيل نفسه
              يتم على جهاز الدفع، والكاشير يسجّل الطريقة فقط.
            </Empty>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الطريقة</th>
                    <th>الحساب</th>
                    <th>الحالة</th>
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
                          {m.isActive ? 'نشطة' : 'موقوفة'}
                        </span>
                      </td>
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={`تعديل ${m.name}`}
                            disabled={busy}
                            onClick={() => {
                              setFailed(null);
                              setForm({ id: m.id, name: m.name, accountId: m.accountId });
                            }}
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={`${m.isActive ? 'إيقاف' : 'تفعيل'} ${m.name}`}
                            disabled={busy}
                            onClick={() => void toggle(m)}
                          >
                            {m.isActive ? 'إيقاف' : 'تفعيل'}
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
              label="حساب فروق الصندوق (العجز والزيادة)"
              value={account}
              onChange={(e) => setPicked(e.target.value)}
            >
              <AccountOptions accounts={data.accounts} types={['expense', 'revenue']} />
            </SelectField>
            {saved ? null : (
              <p className="t-hint">
                بدون هذا الحساب تُغلق الوردية عاديًا، لكن فرق الصندوق لا يدخل الحسابات.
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
              حفظ الحساب
            </button>
          </div>
        </>
      )}
      {form && data ? (
        <Dialog
          title={form.id ? 'تعديل طريقة الدفع' : 'طريقة دفع جديدة'}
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
            label="الاسم كما يظهر للكاشير وعلى الإيصال"
            maxLength={40}
            autoFocus
            value={form.name}
            placeholder="مدى"
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <SelectField
            label="الحساب الذي يصل إليه المبلغ"
            value={form.accountId}
            onChange={(e) => setForm({ ...form, accountId: e.target.value })}
          >
            <AccountOptions accounts={data.accounts} types={['asset']} />
          </SelectField>
        </Dialog>
      ) : null}
    </section>
  );
}
