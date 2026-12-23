'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SubscriptionPayment } from '../../../../components/subscription-payment';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { isOn, READY } from '../../../../lib/apps';
import { messageFor } from '../../../../lib/errors';
import {
  daysText,
  daysUntil,
  formatAmount,
  formatDate,
  formatDateTime,
} from '../../../../lib/format';
import { BILLING_INTERVAL, SUBSCRIPTION_ACTION, SUBSCRIPTION_STATUS } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { SubscriptionView } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

export default function SubscriptionPage() {
  const { access } = useSession();
  const [sub, setSub] = useState<SubscriptionView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await api<SubscriptionView>('/v1/subscription');
      setSub(s);
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  if (!sub) return error ? <Alert tone="bad" title={error} /> : <Loading />;

  const st = SUBSCRIPTION_STATUS[sub.status] ?? { text: sub.status, tone: '' };
  const trialing = sub.status === 'trialing';
  const editable = trialing && can(access, 'company.settings.manage');

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الاشتراك')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel" style={{ marginBottom: 16 }}>
        <div className="t-stats">
          <div className="t-stat">
            <span className="t-stat-l">{tr('الحالة')}</span>
            <span>
              <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
            </span>
            {trialing && sub.trialEndsAt ? (
              <span className="t-stat-n">
                {tr('تنتهي بعد {days} ({date})', {
                  days: daysText(daysUntil(sub.trialEndsAt)),
                  date: formatDate(sub.trialEndsAt),
                })}
              </span>
            ) : sub.currentPeriodEnd ? (
              <span className="t-stat-n">
                {tr('تنتهي الفترة الحالية {date}', { date: formatDate(sub.currentPeriodEnd) })}
              </span>
            ) : null}
            {sub.deletionDueAt ? (
              <span className="t-stat-n">
                {tr('تُحذف البيانات في {date}', { date: formatDate(sub.deletionDueAt) })}
              </span>
            ) : null}
          </div>
          <div className="t-stat">
            <span className="t-stat-l">{tr('الباقة')}</span>
            <span className="t-stat-v" style={{ fontSize: 20 }}>
              {sub.plan ? nameOf(sub.plan) : tr('غير محددة')}
            </span>
            {sub.plan ? (
              <span className="t-stat-n t-num">
                {formatAmount(sub.plan.basePrice)} {sub.plan.currency}{' '}
                {BILLING_INTERVAL[sub.plan.billingInterval]
                  ? tr(BILLING_INTERVAL[sub.plan.billingInterval]!)
                  : ''}{' '}
                + {tr('{amount} لكل مستخدم', { amount: formatAmount(sub.plan.perUserPrice) })}
              </span>
            ) : null}
          </div>
          <div className="t-stat">
            <span className="t-stat-l">{tr('المستخدمون')}</span>
            <span className="t-stat-v t-num">
              {sub.activeUsers}
              {sub.userLimit != null ? (
                <small>{tr('من {limit}', { limit: sub.userLimit })}</small>
              ) : null}
            </span>
          </div>
        </div>
      </section>
      {can(access, 'company.settings.manage') ? (
        <SubscriptionPayment onPaid={() => void load()} />
      ) : null}
      <section className="t-panel" style={{ marginBottom: 16 }}>
        <div className="t-panel-h">
          <b>{tr('الأقسام المفعّلة')}</b>
          <Link
            className="t-push"
            href="/settings/apps"
            style={{ fontSize: 'var(--fs-13)', fontWeight: 700 }}
          >
            {editable ? tr('اختيار الأقسام') : tr('عرض كل الأقسام')}
          </Link>
        </div>
        <div className="t-panel-b t-row">
          {READY.filter((a) => isOn(a, sub.modules)).map((a) => (
            <span key={a.key} className="t-badge is-ok">
              {a.name}
            </span>
          ))}
        </div>
      </section>
      {sub.history.length > 0 ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <b>{tr('السجل')}</b>
          </div>
          <ul className="t-list">
            {sub.history.map((h, i) => (
              <li key={i} className="t-list-row">
                <div style={{ flex: 1 }}>{tr(SUBSCRIPTION_ACTION[h.action] ?? h.action)}</div>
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
