'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Denied, EventsTable, StatusBadge, usePanel } from '../../../../components/platform/common';
import { SupportEnter } from '../../../../components/platform/support-enter';
import { SubscriptionDialog } from '../../../../components/platform/subscription-dialog';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { formatAmount, formatDate, formatDateTime } from '../../../../lib/format';
import { industryOf } from '../../../../lib/apps';
import { MODULE_NAME, PAYMENT_STATUS, SUBSCRIPTION_ACTION } from '../../../../lib/labels';
import { actionsFor, COUNTRY, type CompanyDetail, type SubAction } from '../../../../lib/platform';

export default function CompanyPage() {
  const { id } = useParams<{ id: string }>();
  const {
    data: c,
    error,
    denied,
    reload,
  } = usePanel<CompanyDetail>(`/v1/platform/companies/${id}`);
  const usage = usePanel<{
    salesInvoices: number;
    purchaseInvoices: number;
    journalEntries: number;
    storageBytes: number;
  }>(`/v1/platform/companies/${id}/usage`);
  const [action, setAction] = useState<SubAction | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  if (denied) return <Denied />;
  if (!c) {
    return (
      <main className="t-page">{error ? <Alert tone="bad" title={error} /> : <Loading />}</main>
    );
  }
  const sub = c.subscription;
  const facts: [string, string | null][] = [
    ['الاسم التجاري', c.tradeName],
    ['الدولة', COUNTRY[c.countryCode] ?? c.countryCode],
    ['الرقم الضريبي', c.vatNumber],
    ['السجل التجاري', c.crNumber],
    ['النشاط', industryOf(c.sector)?.name ?? c.sector],
    ['تاريخ التسجيل', formatDate(c.createdAt)],
    ['بريد المالك', c.ownerEmails.join('، ')],
    [
      'المستندات',
      usage.data
        ? `مبيعات ${usage.data.salesInvoices}، مشتريات ${usage.data.purchaseInvoices}، قيود ${usage.data.journalEntries}`
        : null,
    ],
    [
      'تخزين الملفات',
      usage.data ? `${(usage.data.storageBytes / 1024 / 1024).toFixed(1)} ميجا` : null,
    ],
    ['خصم خاص', sub && Number(sub.discountPercent) ? `${sub.discountPercent}%` : 'لا يوجد'],
    ['الوحدات', c.modules.map((m) => MODULE_NAME[m] ?? m).join('، ')],
  ];
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <Link href="/platform">الشركات</Link>
          <h1>{c.legalName}</h1>
        </div>
        <div className="t-actions">
          {sub ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => {
                setSaved(null);
                setAction('discount');
              }}
            >
              {SUBSCRIPTION_ACTION.discount}
            </button>
          ) : null}
          {actionsFor(sub).map((a) => (
            <button
              key={a}
              type="button"
              className={`t-btn ${
                a === 'activate'
                  ? 't-btn-primary'
                  : a === 'extend_trial'
                    ? 't-btn-secondary'
                    : 't-btn-danger-quiet'
              }`}
              onClick={() => {
                setSaved(null);
                setAction(a);
              }}
            >
              {a === 'activate' && sub?.storedStatus === 'active'
                ? 'تجديد أو تغيير الباقة'
                : SUBSCRIPTION_ACTION[a]}
            </button>
          ))}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title={saved} /> : null}
      <SupportEnter companyId={id} />
      <section className="t-panel">
        <div className="t-stats">
          <div className="t-stat">
            <span className="t-stat-l">الاشتراك</span>
            <span>
              <StatusBadge status={sub?.status ?? 'suspended'} />
            </span>
            {sub?.status === 'trialing' ? (
              <span className="t-stat-n">تنتهي التجربة {formatDate(sub.trialEndsAt)}</span>
            ) : sub?.currentPeriodEnd ? (
              <span className="t-stat-n">نهاية الفترة {formatDate(sub.currentPeriodEnd)}</span>
            ) : null}
            {sub?.deletionDueAt ? (
              <span className="t-stat-n">
                موعد حذف البيانات المستحق {formatDate(sub.deletionDueAt)}
              </span>
            ) : null}
          </div>
          <div className="t-stat">
            <span className="t-stat-l">الباقة</span>
            <span className="t-stat-v" style={{ fontSize: 20 }}>
              {sub?.plan ? (sub.plan.nameAr ?? sub.plan.key) : 'بدون باقة'}
            </span>
          </div>
          <div className="t-stat">
            <span className="t-stat-l">المستخدمون</span>
            <span className="t-stat-v">
              {c.activeUsers}
              {sub?.userLimit != null ? <small>من {sub.userLimit}</small> : null}
            </span>
            <Link className="t-stat-n" href={`/platform/users?company=${id}`}>
              عرض المستخدمين
            </Link>
          </div>
        </div>
      </section>
      <section className="t-panel">
        <div className="t-panel-h">
          <b>بيانات الشركة</b>
        </div>
        <dl className="t-panel-b t-grid-2" style={{ margin: 0 }}>
          {facts.map(([label, value]) => (
            <div key={label} style={{ minWidth: 0 }}>
              <dt className="t-stat-l">{label}</dt>
              <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>
                {value ? <bdi>{value}</bdi> : <span className="t-faint">غير مسجل</span>}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="t-panel">
        <div className="t-panel-h">
          <b>سجل الاشتراك</b>
        </div>
        {c.history.length === 0 ? (
          <Empty title="لا توجد تغييرات على الاشتراك" icon="info" />
        ) : (
          <EventsTable rows={c.history} />
        )}
      </section>
      {c.payments?.length ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <b>المدفوعات الإلكترونية</b>
          </div>
          <ul className="t-list">
            {c.payments.map((p) => (
              <li key={p.id} className="t-list-row">
                <div style={{ flex: 1 }}>
                  <span className="t-num">
                    {formatAmount(p.amount)} {p.currency}
                  </span>{' '}
                  <span className={`t-badge ${PAYMENT_STATUS[p.status]?.tone ?? ''}`}>
                    {PAYMENT_STATUS[p.status]?.text ?? p.status}
                  </span>
                  {p.isTest ? <span className="t-faint"> تجريبي</span> : null}
                  {p.needsReview ? <span className="t-badge is-bad">يحتاج مراجعة</span> : null}
                </div>
                <span className="t-faint t-num" style={{ fontSize: 12 }}>
                  {formatDateTime(p.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {action ? (
        <SubscriptionDialog
          action={action}
          company={c}
          onClose={() => setAction(null)}
          onDone={() => {
            setSaved(`تم: ${SUBSCRIPTION_ACTION[action]}. وصل إشعار لمالك الشركة.`);
            setAction(null);
            void reload();
          }}
        />
      ) : null}
    </main>
  );
}
