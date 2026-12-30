'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { ConfirmDialog } from '../purchases/common';
import { FailureAlert, METER_UNIT, MNT, useMntAccess, useMntSave, type Plan } from './data';
import { dueState, intervalText } from './format';
import { PlanDialog } from './plan-dialog';
import { tr } from '../../lib/i18n';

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
                  {intervalText(p.every, p.unit)} · {tr('الموعد القادم')}{' '}
                  <span className="t-num">{formatDate(p.nextDue)}</span>
                  {p.assignee ? ` · ${p.assignee.email}` : ''}
                </span>
                {p.meterEvery && p.meterUnit ? (
                  <span className="t-muted" style={{ display: 'block' }}>
                    {tr('وكل {every} {unit}، القادم عند {next}', {
                      every: p.meterEvery,
                      unit: tr(METER_UNIT[p.meterUnit]),
                      next: p.meterNext!,
                    })}
                  </span>
                ) : null}
                {p.parts?.length ? (
                  <span className="t-muted" style={{ display: 'block' }}>
                    {tr('القطع')}: {p.parts.map((x) => `${x.nameAr} × ${x.qty}`).join(' · ')}
                  </span>
                ) : null}
              </span>
              <span className="t-row mnt-side">
                {state === 'overdue' ? (
                  <span className="t-badge is-bad">{tr('متأخرة')}</span>
                ) : null}
                {state === 'soon' ? <span className="t-badge is-warn">{tr('قريبة')}</span> : null}
                {p.isActive ? null : <span className="t-badge">{tr('موقوفة')}</span>}
                {p.openOrderId && (may('orders.view') || may('orders.manage')) ? (
                  <Link href={`/maintenance/orders/${p.openOrderId}`}>{tr('الأمر المفتوح')}</Link>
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
                    {tr('إنشاء الأمر الآن')}
                  </button>
                ) : null}
                {p.contractId ? (
                  <Link href={`/maintenance/contracts/${p.contractId}`}>{tr('ضمن عقد')}</Link>
                ) : null}
                {manage && !p.contractId ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setEditing(p)}
                    >
                      {tr('تعديل')}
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
                      {p.isActive ? tr('إيقاف', undefined, 'plan') : tr('تفعيل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm"
                      onClick={() => setDeleting(p)}
                    >
                      {tr('حذف')}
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
          title={tr('حذف خطة الصيانة')}
          confirm={tr('حذف')}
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
          {tr('تُحذف خطة «{title}». الخطة التي أنشأت أوامر صيانة لا تُحذف، ويمكن إيقافها.', {
            title: deleting.title,
          })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
