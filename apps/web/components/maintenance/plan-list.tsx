'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { ConfirmDialog } from '../purchases/common';
import { FailureAlert, MNT, useMntAccess, useMntSave, type Plan } from './data';
import { dueState, intervalText } from './format';
import { PlanDialog } from './plan-dialog';

/** Periodic plans with their actions; `withEquipment` is off on the page of one equipment. */
export function PlanList({
  plans,
  withEquipment = true,
  onChanged,
}: {
  plans: Plan[];
  withEquipment?: boolean;
  onChanged: () => void;
}) {
  const router = useRouter();
  const { may } = useMntAccess();
  const manage = may('equipment.manage');
  const [editing, setEditing] = useState<Plan | null>(null);
  const [deleting, setDeleting] = useState<Plan | null>(null);
  const { busy, failure, save } = useMntSave();

  return (
    <>
      <div style={{ paddingInline: 16 }}>
        <FailureAlert failure={failure} />
      </div>
      <ul className="t-list">
        {plans.map((p) => {
          const state = p.isActive ? dueState(p.nextDue, p.leadDays, today()) : null;
          return (
            <li key={p.id} className="t-list-row mnt-row">
              <span className="mnt-main">
                <b>{p.title}</b>
                <span className="t-muted" style={{ display: 'block' }}>
                  {withEquipment ? (
                    <>
                      <Link href={`/maintenance/equipment/${p.equipment.id}`}>
                        {p.equipment.name}
                      </Link>{' '}
                      ·{' '}
                    </>
                  ) : null}
                  {intervalText(p.every, p.unit)} · الموعد القادم{' '}
                  <span className="t-num">{formatDate(p.nextDue)}</span>
                  {p.assignee ? ` · ${p.assignee.email}` : ''}
                </span>
              </span>
              <span className="t-row mnt-side">
                {state === 'overdue' ? <span className="t-badge is-bad">متأخرة</span> : null}
                {state === 'soon' ? <span className="t-badge is-warn">قريبة</span> : null}
                {p.isActive ? null : <span className="t-badge">موقوفة</span>}
                {p.openOrderId && (may('orders.view') || may('orders.manage')) ? (
                  <Link href={`/maintenance/orders/${p.openOrderId}`}>الأمر المفتوح</Link>
                ) : null}
                {may('orders.manage') && p.isActive && !p.openOrderId ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void save(async () => {
                        const made = await api<{ id: string }>(`${MNT}/plans/${p.id}/order`, {
                          method: 'POST',
                        });
                        router.push(`/maintenance/orders/${made.id}`);
                      })
                    }
                  >
                    إنشاء الأمر الآن
                  </button>
                ) : null}
                {manage ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setEditing(p)}
                    >
                      تعديل
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void save(async () => {
                          await api(`${MNT}/plans/${p.id}`, {
                            method: 'PATCH',
                            body: { isActive: !p.isActive },
                          });
                          onChanged();
                        })
                      }
                    >
                      {p.isActive ? 'إيقاف' : 'تفعيل'}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm"
                      onClick={() => setDeleting(p)}
                    >
                      حذف
                    </button>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {editing ? (
        <PlanDialog
          plan={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title="حذف خطة الصيانة"
          confirm="حذف"
          danger
          busy={busy}
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            const id = deleting.id;
            setDeleting(null);
            void save(async () => {
              await api(`${MNT}/plans/${id}`, { method: 'DELETE' });
              onChanged();
            });
          }}
        >
          تُحذف خطة «{deleting.title}». الخطة التي أنشأت أوامر صيانة لا تُحذف، ويمكن إيقافها.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
