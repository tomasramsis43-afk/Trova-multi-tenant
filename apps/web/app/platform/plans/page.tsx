'use client';

import { useState } from 'react';
import { Denied, usePanel } from '../../../components/platform/common';
import { PlanDialog } from '../../../components/platform/plan-dialog';
import { Alert, Dialog, Empty, Loading } from '../../../components/ui';
import { currencyLabel, formatAmount, formatDateTime } from '../../../lib/format';
import { BILLING_INTERVAL, MODULE_NAME } from '../../../lib/labels';
import { COUNTRY, type PlatformPlan } from '../../../lib/platform';

export default function PlansPage() {
  const { data: plans, error, denied, reload } = usePanel<PlatformPlan[]>('/v1/platform/plans');
  const [dialog, setDialog] = useState<{ plan: PlatformPlan | null } | null>(null);

  const [history, setHistory] = useState<PlatformPlan | null>(null);

  if (denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>الباقات والأسعار</h1>
          <p>الباقة المنشورة تظهر أسعارها للعامة ويمكن تفعيل الشركات عليها. المسودة لك وحدك.</p>
        </div>
        <button
          type="button"
          className="t-btn t-btn-primary t-push"
          onClick={() => setDialog({ plan: null })}
        >
          باقة جديدة
        </button>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!plans ? (
          error ? null : (
            <Loading />
          )
        ) : plans.length === 0 ? (
          <Empty title="لا توجد باقات بعد" icon="info">
            أضف باقة كمسودة، وانشرها عندما تستقر على السعر.
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الباقة</th>
                  <th>الدولة</th>
                  <th className="n">السعر الأساسي</th>
                  <th className="n">لكل مستخدم إضافي</th>
                  <th>المستخدمون</th>
                  <th>الوحدات</th>
                  <th>الحالة</th>
                  <th>
                    <span className="t-sr">إجراءات</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.nameAr}
                      <span className="t-sub">
                        <bdi>{p.key}</bdi>
                      </span>
                    </td>
                    <td>{COUNTRY[p.countryCode] ?? p.countryCode}</td>
                    <td className="n t-num">
                      {formatAmount(p.basePrice)} {currencyLabel(p.currency)}
                      <span className="t-sub">{BILLING_INTERVAL[p.billingInterval]}</span>
                    </td>
                    <td className="n t-num">
                      {formatAmount(p.perUserPrice)} {currencyLabel(p.currency)}
                    </td>
                    <td>
                      {p.includedUsers} ضمن السعر
                      <span className="t-sub">
                        {p.maxUsers === null ? 'بدون حد أقصى' : `الحد الأقصى ${p.maxUsers}`}
                      </span>
                    </td>
                    <td style={{ minWidth: 180 }}>
                      {p.modules.map((m) => MODULE_NAME[m] ?? m).join('، ') || 'النواة فقط'}
                    </td>
                    <td>
                      <span className={`t-badge ${p.isActive ? 'is-ok' : ''}`}>
                        {p.isActive ? 'منشورة' : 'مسودة'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={`تعديل ${p.nameAr}`}
                        onClick={() => setDialog({ plan: p })}
                      >
                        تعديل
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={`سجل أسعار ${p.nameAr}`}
                        onClick={() => setHistory(p)}
                      >
                        سجل الأسعار
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {history ? <PriceHistory plan={history} onClose={() => setHistory(null)} /> : null}
      {dialog ? (
        <PlanDialog
          plan={dialog.plan}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void reload();
          }}
        />
      ) : null}
    </main>
  );
}

function PriceHistory({ plan, onClose }: { plan: PlatformPlan; onClose: () => void }) {
  const { data, error } = usePanel<
    {
      id: string;
      basePrice: string;
      perUserPrice: string;
      includedUsers: number;
      currency: string;
      at: string;
      actorEmail: string | null;
    }[]
  >(`/v1/platform/plans/${plan.id}/prices`);
  return (
    <Dialog
      title={`سجل أسعار ${plan.nameAr}`}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          إغلاق
        </button>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        error ? null : (
          <Loading />
        )
      ) : data.length === 0 ? (
        <Empty title="لا تغييرات مسجلة" icon="info" />
      ) : (
        <ul className="t-list">
          {data.map((r) => (
            <li key={r.id} className="t-list-row">
              <div style={{ flex: 1 }}>
                <span className="t-num">
                  {formatAmount(r.basePrice)} + {formatAmount(r.perUserPrice)}{' '}
                  {currencyLabel(r.currency)}
                </span>
                <span className="t-sub">
                  {r.includedUsers} ضمن السعر · {formatDateTime(r.at)} · <bdi>{r.actorEmail}</bdi>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
