'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import {
  daysText,
  daysUntil,
  formatAmount,
  formatDate,
  formatDateTime,
} from '../../../../lib/format';
import {
  BILLING_INTERVAL,
  MODULE_CHOICES,
  MODULE_NAME,
  SUBSCRIPTION_ACTION,
  SUBSCRIPTION_STATUS,
} from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { SubscriptionView } from '../../../../lib/types';

export default function SubscriptionPage() {
  const { access, refresh } = useSession();
  const [sub, setSub] = useState<SubscriptionView | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api<SubscriptionView>('/v1/subscription');
      setSub(s);
      setPicked(new Set(s.modules));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function saveModules() {
    setBusy(true);
    setSaved(false);
    try {
      await api('/v1/subscription/modules', { method: 'PUT', body: { modules: [...picked] } });
      setSaved(true);
      await load();
      await refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (!sub) return error ? <Alert tone="bad" title={error} /> : <Loading />;

  const st = SUBSCRIPTION_STATUS[sub.status] ?? { text: sub.status, tone: '' };
  const trialing = sub.status === 'trialing';
  const editable = trialing && can(access, 'company.settings.manage');
  const changed =
    picked.size !== sub.modules.length || [...picked].some((m) => !sub.modules.includes(m));

  return (
    <>
      <div className="t-ph">
        <h1>الاشتراك</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title="حُفظت الوحدات." /> : null}
      <section className="t-panel" style={{ marginBottom: 16 }}>
        <div className="t-stats">
          <div className="t-stat">
            <span className="t-stat-l">الحالة</span>
            <span>
              <span className={`t-badge ${st.tone}`}>{st.text}</span>
            </span>
            {trialing && sub.trialEndsAt ? (
              <span className="t-stat-n">
                تنتهي بعد {daysText(daysUntil(sub.trialEndsAt))} ({formatDate(sub.trialEndsAt)})
              </span>
            ) : sub.currentPeriodEnd ? (
              <span className="t-stat-n">
                تنتهي الفترة الحالية {formatDate(sub.currentPeriodEnd)}
              </span>
            ) : null}
            {sub.deletionDueAt ? (
              <span className="t-stat-n">تُحذف البيانات في {formatDate(sub.deletionDueAt)}</span>
            ) : null}
          </div>
          <div className="t-stat">
            <span className="t-stat-l">الباقة</span>
            <span className="t-stat-v" style={{ fontSize: 20 }}>
              {sub.plan ? sub.plan.nameAr : 'غير محددة'}
            </span>
            {sub.plan ? (
              <span className="t-stat-n t-num">
                {formatAmount(sub.plan.basePrice)} {sub.plan.currency}{' '}
                {BILLING_INTERVAL[sub.plan.billingInterval] ?? ''} +{' '}
                {formatAmount(sub.plan.perUserPrice)} لكل مستخدم
              </span>
            ) : null}
          </div>
          <div className="t-stat">
            <span className="t-stat-l">المستخدمون</span>
            <span className="t-stat-v t-num">
              {sub.activeUsers}
              {sub.userLimit != null ? <small>من {sub.userLimit}</small> : null}
            </span>
          </div>
        </div>
      </section>
      <section className="t-panel" style={{ marginBottom: 16 }}>
        <div className="t-panel-h">
          <b>الوحدات</b>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 6 }}>
          {MODULE_CHOICES.map((m) => (
            <label key={m} className="t-check">
              <input
                type="checkbox"
                checked={picked.has(m)}
                disabled={!editable}
                onChange={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (!n.delete(m)) n.add(m);
                    return n;
                  })
                }
              />
              {MODULE_NAME[m]}
            </label>
          ))}
        </div>
        {editable ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={saveModules}
              disabled={busy || !changed}
            >
              حفظ الوحدات
            </button>
          </div>
        ) : null}
      </section>
      {sub.history.length > 0 ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <b>السجل</b>
          </div>
          <ul className="t-list">
            {sub.history.map((h, i) => (
              <li key={i} className="t-list-row">
                <div style={{ flex: 1 }}>{SUBSCRIPTION_ACTION[h.action] ?? h.action}</div>
                <span className="t-faint t-num" style={{ fontSize: 12 }}>
                  {formatDateTime(h.at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
